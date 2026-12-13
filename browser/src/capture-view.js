import * as THREE from "three";
import { NodeMaterial, PointsNodeMaterial } from "three/webgpu";
import {
  Discard,
  Fn,
  If,
  abs,
  attribute,
  cameraProjectionMatrix,
  dot,
  exp,
  float,
  length,
  max,
  min,
  modelViewMatrix,
  normalize,
  positionGeometry,
  select,
  sqrt,
  sRGBTransferEOTF,
  uniform,
  varyingProperty,
  vec2,
  vec3,
  vec4,
} from "three/tsl";
import { splatColor } from "./sh.js";
// GLSL splat material for WebGLRenderer.
const vertexShader = `
attribute vec3 centre; attribute vec3 covA; attribute vec3 covB; attribute vec4 rgba;
uniform vec2 viewport; varying vec2 local; varying vec4 tint;
void main(){
 vec4 c=modelViewMatrix*vec4(centre,1.); vec4 clip=projectionMatrix*c;
 if(c.z>=-.001){gl_Position=vec4(2.,2.,2.,1.);local=vec2(100.);tint=vec4(0.);return;}
 float z=-c.z; vec2 f=.5*viewport*vec2(projectionMatrix[0][0],projectionMatrix[1][1]);
 mat3 covariance=mat3(covA.x,covA.y,covA.z,covA.y,covB.x,covB.y,covA.z,covB.y,covB.z);
 mat3 r=mat3(modelViewMatrix); mat3 cv=r*covariance*transpose(r);
 vec3 jx=vec3(f.x/z,0.,f.x*c.x/(z*z));vec3 jy=vec3(0.,f.y/z,f.y*c.y/(z*z));
 float a=dot(jx,cv*jx)+.3;float b=dot(jx,cv*jy);float d=dot(jy,cv*jy)+.3;
 float mid=.5*(a+d);float rad=length(vec2(.5*(a-d),b));
 float l1=max(mid+rad,.01),l2=max(mid-rad,.01);
 vec2 axis=abs(b)>1e-6?normalize(vec2(b,l1-a)):(a>=d?vec2(1.,0.):vec2(0.,1.));
 local=position.xy*3.; vec2 offset=local.x*sqrt(l1)*axis+local.y*sqrt(l2)*vec2(-axis.y,axis.x);
 clip.xy+=2.*offset/viewport*clip.w;gl_Position=clip;tint=rgba;
}`;
const fragmentShader = `varying vec2 local;varying vec4 tint;void main(){float r=dot(local,local);if(r>9.)discard;gl_FragColor=vec4(tint.rgb,min(.999,tint.a*exp(-.5*r)));}`;
// The same splat projection as a node material for WebGPURenderer.
function splatNodeMaterial(viewport) {
  const local = varyingProperty("vec2", "vLocal"),
    tint = varyingProperty("vec4", "vTint");
  const material = new NodeMaterial();
  material.vertexNode = Fn(() => {
    const c = modelViewMatrix.mul(vec4(attribute("centre", "vec3"), 1)).toVar();
    const clip = vec4(2, 2, 2, 1).toVar();
    local.assign(vec2(100));
    tint.assign(vec4(0));
    If(c.z.lessThan(-0.001), () => {
      const z = c.z.negate();
      const f = viewport
        .mul(0.5)
        .mul(
          vec2(
            cameraProjectionMatrix.element(0).x,
            cameraProjectionMatrix.element(1).y
          )
        );
      const covA = attribute("covA", "vec3"),
        covB = attribute("covB", "vec3");
      const jx = vec3(f.x.div(z), 0, f.x.mul(c.x).div(z.mul(z))),
        jy = vec3(0, f.y.div(z), f.y.mul(c.y).div(z.mul(z)));
      // u = Rᵀ·jx and v = Rᵀ·jy, so uᵀΣu = jxᵀ(RΣRᵀ)jx without a mat3.
      const col = (i) => modelViewMatrix.element(i).xyz;
      const u = vec3(dot(col(0), jx), dot(col(1), jx), dot(col(2), jx)),
        v = vec3(dot(col(0), jy), dot(col(1), jy), dot(col(2), jy));
      const sigma = (w) =>
        vec3(
          dot(covA, w),
          dot(vec3(covA.y, covB.x, covB.y), w),
          dot(vec3(covA.z, covB.y, covB.z), w)
        );
      const a = dot(u, sigma(u)).add(0.3),
        b = dot(u, sigma(v)),
        d = dot(v, sigma(v)).add(0.3);
      const mid = a.add(d).mul(0.5),
        rad = length(vec2(a.sub(d).mul(0.5), b));
      const l1 = max(mid.add(rad), 0.01),
        l2 = max(mid.sub(rad), 0.01);
      const axis = select(
        abs(b).greaterThan(1e-6),
        normalize(vec2(b, l1.sub(a))),
        select(a.greaterThanEqual(d), vec2(1, 0), vec2(0, 1))
      );
      const l = positionGeometry.xy.mul(3);
      const offset = axis
        .mul(l.x.mul(sqrt(l1)))
        .add(vec2(axis.y.negate(), axis.x).mul(l.y.mul(sqrt(l2))));
      const p = cameraProjectionMatrix.mul(c);
      clip.assign(vec4(p.xy.add(offset.mul(2).div(viewport).mul(p.w)), p.zw));
      local.assign(l);
      tint.assign(attribute("rgba", "vec4"));
    });
    return clip;
  })();
  // WebGPURenderer blends in linear space and encodes sRGB on output; the GLSL path writes colours as-is.
  material.fragmentNode = Fn(() => {
    const r = dot(local, local);
    Discard(r.greaterThan(9));
    return vec4(
      sRGBTransferEOTF(tint.rgb),
      min(float(0.999), tint.a.mul(exp(r.mul(-0.5))))
    );
  })();
  return material;
}
export class CaptureView {
  constructor({ webgpu = false } = {}) {
    this.webgpu = webgpu;
    this.viewport = new THREE.Vector2(1, 1);
    this.group = new THREE.Group();
    this.object = null;
    this.frame = null;
    this.lastSort = "";
  }
  setFrame(frame) {
    this.disposeObject();
    this.frame = frame;
    const g = new THREE.BufferGeometry();
    let material;
    if (frame.kind === "gaussians") {
      const geometry = new THREE.InstancedBufferGeometry();
      geometry.setAttribute(
        "position",
        new THREE.Float32BufferAttribute(
          [-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0],
          3
        )
      );
      geometry.setIndex([0, 1, 2, 0, 2, 3]);
      for (const [name, size] of [
        ["centre", 3],
        ["covA", 3],
        ["covB", 3],
        ["rgba", 4],
      ])
        geometry.setAttribute(
          name,
          new THREE.InstancedBufferAttribute(
            new Float32Array(frame.count * size),
            size
          )
        );
      geometry.instanceCount = frame.count;
      material = this.webgpu
        ? splatNodeMaterial(uniform(this.viewport))
        : new THREE.ShaderMaterial({
            vertexShader,
            fragmentShader,
            uniforms: { viewport: { value: this.viewport } },
          });
      Object.assign(material, {
        transparent: true,
        depthWrite: false,
        depthTest: true,
        side: THREE.DoubleSide,
      });
      this.object = new THREE.Mesh(geometry, material);
      this.object.frustumCulled = false;
      this.lastSort = "";
      g.dispose();
    } else {
      g.setAttribute("position", new THREE.BufferAttribute(frame.positions, 3));
      g.setAttribute("color", new THREE.BufferAttribute(frame.rgba, 4));
      if (frame.faces) {
        g.setIndex(new THREE.BufferAttribute(frame.faces, 1));
        g.computeVertexNormals();
        material = new THREE.MeshBasicMaterial({
          vertexColors: true,
          side: THREE.DoubleSide,
        });
        this.object = new THREE.Mesh(g, material);
      } else if (this.webgpu) {
        // WebGPU draws THREE.Points one pixel wide, so sized points are instanced quads.
        g.dispose();
        const geometry = new THREE.InstancedBufferGeometry();
        geometry.setAttribute(
          "position",
          new THREE.Float32BufferAttribute(
            [-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0],
            3
          )
        );
        geometry.setIndex([0, 1, 2, 0, 2, 3]);
        geometry.setAttribute(
          "centre",
          new THREE.InstancedBufferAttribute(frame.positions, 3)
        );
        geometry.setAttribute(
          "rgba",
          new THREE.InstancedBufferAttribute(frame.rgba, 4)
        );
        geometry.instanceCount = frame.count;
        material = new PointsNodeMaterial({ size: 0.01, sizeAttenuation: true });
        material.positionNode = attribute("centre", "vec3");
        material.colorNode = attribute("rgba", "vec4");
        this.object = new THREE.Mesh(geometry, material);
        this.object.frustumCulled = false;
      } else {
        material = new THREE.PointsMaterial({
          size: 0.01,
          vertexColors: true,
          sizeAttenuation: true,
        });
        this.object = new THREE.Points(g, material);
      }
    }
    this.group.add(this.object);
  }
  update(camera, renderer) {
    if (this.frame?.kind !== "gaussians") return;
    renderer.getDrawingBufferSize(this.viewport);
    this.group.updateMatrixWorld(true);
    camera.updateMatrixWorld();
    const matrix = new THREE.Matrix4().multiplyMatrices(
      camera.matrixWorldInverse,
      this.group.matrixWorld
    );
    const key = matrix.elements.join(",");
    if (key === this.lastSort) return;
    this.lastSort = key;
    const f = this.frame,
      m = matrix.elements;
    const order = Array.from({ length: f.count }, (_, i) => i);
    const depth = (i) =>
      m[2] * f.positions[i * 3] +
      m[6] * f.positions[i * 3 + 1] +
      m[10] * f.positions[i * 3 + 2] +
      m[14];
    order.sort((a, b) => depth(a) - depth(b) || a - b);
    const attrs = this.object.geometry.attributes;
    const localCamera = new THREE.Vector3()
      .setFromMatrixPosition(camera.matrixWorld)
      .applyMatrix4(this.group.matrixWorld.clone().invert());
    for (let j = 0; j < order.length; j++) {
      const i = order[j];
      attrs.centre.array.set(f.positions.subarray(i * 3, i * 3 + 3), j * 3);
      attrs.rgba.array.set(f.rgba.subarray(i * 4, i * 4 + 4), j * 4);
      if (f.sh) attrs.rgba.array.set(splatColor(f, i, localCamera), j * 4);
      attrs.covA.array.set(f.covariance.subarray(i * 6, i * 6 + 3), j * 3);
      attrs.covB.array.set(f.covariance.subarray(i * 6 + 3, i * 6 + 6), j * 3);
    }
    for (const name of ["centre", "rgba", "covA", "covB"])
      attrs[name].needsUpdate = true;
  }
  disposeObject() {
    if (this.object) {
      this.group.remove(this.object);
      this.object.geometry.dispose();
      this.object.material.dispose();
      this.object = null;
    }
  }
  close() {
    this.disposeObject();
    this.frame = null;
  }
}
