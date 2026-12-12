import * as THREE from "three";
import { splatColor } from "./sh.js";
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
export class CaptureView {
  constructor() {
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
      material = new THREE.ShaderMaterial({
        vertexShader,
        fragmentShader,
        uniforms: { viewport: { value: new THREE.Vector2(1, 1) } },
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
    renderer.getDrawingBufferSize(this.object.material.uniforms.viewport.value);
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
