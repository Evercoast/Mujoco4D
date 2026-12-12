import * as THREE from "three";
import loadMujoco from "../vendor/mujoco.js";
export const DEMO_XML = `<mujoco model="capture-camera-example"><option timestep="0.002" gravity="0 0 -9.81"/>
<visual><global offwidth="1280" offheight="720"/></visual>
<worldbody><light pos="0 -2 4"/><camera name="front" pos="0 -4 1.4" xyaxes="1 0 0 0 0 1" fovy="45"/>
<camera name="side" pos="4 0 1.4" xyaxes="0 1 0 0 0 1" fovy="45"/>
<geom type="plane" size="5 5 .1" rgba=".18 .18 .18 1"/>
<body name="occluder" pos=".5 -.5 .7"><geom type="box" size=".12 .12 .7" rgba=".5 .5 .5 1"/></body>
<body pos="1 0 .2"><geom type="cylinder" size=".15 .2"/>
<body pos="0 0 .2"><joint name="shoulder" type="hinge" axis="0 1 0" damping="2" range="-1 1"/>
<geom type="capsule" fromto="0 0 0 0 0 .7" size=".06" rgba=".7 .7 .7 1"/></body></body>
<body name="box" pos="1.6 0 1.5"><freejoint/><geom type="box" size=".12 .12 .12" mass=".2" rgba=".6 .6 .6 1"/></body>
</worldbody><actuator><position joint="shoulder" kp="30" ctrlrange="-1 1"/></actuator></mujoco>`;
export class Physics {
  constructor() {
    this.group = new THREE.Group();
    this.meshes = [];
    this.commands = [];
  }
  async initialize() {
    this.mj = await loadMujoco({
      locateFile: (f) => new URL("../vendor/" + f, import.meta.url).href,
    });
    this.loadXml(DEMO_XML);
  }
  loadXml(xml) {
    const model = this.mj.MjModel.from_xml_string(xml);
    this.adopt(model);
  }
  loadFiles(files, entry) {
    const root = "/capture-model-" + Date.now();
    this.mj.FS.mkdir(root);
    try {
      for (const [path, bytes] of files) {
        if (
          path.split("/").some((p) => p === ".." || p === "") ||
          path.startsWith("/")
        )
          throw Error("Invalid model asset path");
        const target = root + "/" + path;
        this.mj.FS.mkdirTree(target.slice(0, target.lastIndexOf("/")));
        this.mj.FS.writeFile(target, bytes);
      }
      this.adopt(this.mj.MjModel.from_xml_path(root + "/" + entry));
    } finally {
      const remove = (path) => {
        for (const name of this.mj.FS.readdir(path)) {
          if (name === "." || name === "..") continue;
          const child = path + "/" + name;
          this.mj.FS.isDir(this.mj.FS.stat(child).mode)
            ? remove(child)
            : this.mj.FS.unlink(child);
        }
        this.mj.FS.rmdir(path);
      };
      remove(root);
    }
  }
  adopt(model) {
    // Build the complete replacement first; unsupported visual types fail explicitly.
    const data = new this.mj.MjData(model),
      meshes = [];
    try {
      for (let i = 0; i < model.ngeom; i++) {
        const size = Array.from(model.geom_size.slice(i * 3, i * 3 + 3)),
          type = model.geom_type[i];
        let g;
        if (type === 0)
          g = new THREE.PlaneGeometry((size[0] || 5) * 2, (size[1] || 5) * 2);
        else if (type === 2) g = new THREE.SphereGeometry(size[0], 24, 16);
        else if (type === 3) {
          g = new THREE.CapsuleGeometry(size[0], size[1] * 2, 6, 16);
          g.rotateX(Math.PI / 2);
        } else if (type === 4) {
          g = new THREE.SphereGeometry(1, 24, 16);
          g.scale(...size);
        } else if (type === 5) {
          g = new THREE.CylinderGeometry(size[0], size[0], size[1] * 2, 24);
          g.rotateX(Math.PI / 2);
        } else if (type === 6)
          g = new THREE.BoxGeometry(...size.map((x) => x * 2));
        else if (type === 7) {
          const id = model.geom_dataid[i],
            va = model.mesh_vertadr[id],
            vn = model.mesh_vertnum[id],
            fa = model.mesh_faceadr[id],
            fn = model.mesh_facenum[id];
          g = new THREE.BufferGeometry();
          g.setAttribute(
            "position",
            new THREE.Float32BufferAttribute(
              Array.from(model.mesh_vert.slice(va * 3, (va + vn) * 3)),
              3
            )
          );
          g.setIndex(Array.from(model.mesh_face.slice(fa * 3, (fa + fn) * 3)));
          g.computeVertexNormals();
        } else
          throw Error(
            `Unsupported browser visual geometry ${type}; use the native Python renderer for this model`
          );
        const color = model.geom_rgba.slice(i * 4, i * 4 + 4);
        const mesh = new THREE.Mesh(
          g,
          new THREE.MeshStandardMaterial({
            color: new THREE.Color(...color.slice(0, 3)),
            opacity: color[3],
            transparent: color[3] < 1,
            side: THREE.DoubleSide,
            roughness: 0.8,
          })
        );
        mesh.userData.geomId = i;
        meshes.push(mesh);
      }
    } catch (e) {
      for (const mesh of meshes) {
        mesh.geometry.dispose();
        mesh.material.dispose();
      }
      data.delete();
      model.delete();
      throw e;
    }
    this.clear();
    this.model = model;
    this.data = data;
    this.meshes = meshes;
    this.commands = Array(model.nu).fill(0);
    meshes.forEach((m) => this.group.add(m));
    this.reset();
  }
  reset() {
    this.mj.mj_resetData(this.model, this.data);
    this.mj.mj_forward(this.model, this.data);
    this.update();
  }
  advance(target, maxSteps = 500) {
    if (target < this.data.time - this.model.opt.timestep / 2) this.reset();
    let steps = 0;
    while (
      this.data.time + this.model.opt.timestep <= target + 1e-10 &&
      steps++ < maxSteps
    ) {
      this.commands.forEach((v, i) => (this.data.ctrl[i] = v));
      this.mj.mj_step(this.model, this.data);
    }
    this.mj.mj_forward(this.model, this.data);
    this.update();
    return Math.abs(this.data.time - target) < this.model.opt.timestep + 1e-8;
  }
  update() {
    const matrix = new THREE.Matrix4();
    for (const mesh of this.meshes) {
      const i = mesh.userData.geomId,
        p = i * 3,
        r = i * 9,
        a = this.data.geom_xmat;
      mesh.position.fromArray(this.data.geom_xpos, p);
      matrix.set(
        a[r],
        a[r + 1],
        a[r + 2],
        0,
        a[r + 3],
        a[r + 4],
        a[r + 5],
        0,
        a[r + 6],
        a[r + 7],
        a[r + 8],
        0,
        0,
        0,
        0,
        1
      );
      mesh.quaternion.setFromRotationMatrix(matrix);
    }
  }
  camera(index, camera) {
    if (
      this.model.cam_orthographic?.[index] ||
      this.model.cam_sensorsize
        ?.slice(index * 2, index * 2 + 2)
        .some((v) => v !== 0)
    )
      throw Error("Browser camera adapter requires a perspective fovy camera");
    const p = this.data.cam_xpos,
      r = this.data.cam_xmat;
    const i = index * 9;
    const m = new THREE.Matrix4().set(
      r[i],
      r[i + 1],
      r[i + 2],
      p[index * 3],
      r[i + 3],
      r[i + 4],
      r[i + 5],
      p[index * 3 + 1],
      r[i + 6],
      r[i + 7],
      r[i + 8],
      p[index * 3 + 2],
      0,
      0,
      0,
      1
    );
    camera.position.setFromMatrixPosition(m);
    camera.quaternion.setFromRotationMatrix(m);
    camera.fov = this.model.cam_fovy[index];
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
  }
  clear() {
    for (const mesh of this.meshes) {
      this.group.remove(mesh);
      mesh.geometry.dispose();
      mesh.material.dispose();
    }
    this.meshes = [];
    this.data?.delete();
    this.model?.delete();
    this.data = null;
    this.model = null;
  }
  close() {
    this.clear();
  }
}
