import { Box3, MathUtils, Vector3 } from 'three';

const views = {
  front: [0,0,1], back: [0,0,-1], left: [-1,0,0], right: [1,0,0],
  top: [0,1,0.00001], bottom: [0,-1,0.00001], iso: [0.78,0.65,0.85],
};

// Only paper meshes determine the frame. Labels and the helper grid must not change the scale.
export function frameBox(state, preset, fit = true) {
  const {rootWrapper, camera, controls, grid, ground} = state;
  if (!rootWrapper || !camera) return;
  rootWrapper.updateWorldMatrix(true,true);
  const bounds = new Box3();
  const corners = [];
  rootWrapper.traverse(obj => {
    if (!obj.isMesh) return;
    if (!obj.geometry.boundingBox) obj.geometry.computeBoundingBox();
    const {min,max} = obj.geometry.boundingBox;
    for (let i=0;i<8;i++) {
      const p = new Vector3(i&1 ? min.x : max.x, i&2 ? min.y : max.y, i&4 ? min.z : max.z)
        .applyMatrix4(obj.matrixWorld);
      bounds.expandByPoint(p);
      corners.push(p);
    }
  });
  if (bounds.isEmpty()) return;
  const center = bounds.getCenter(new Vector3());
  const span = Math.max(1,bounds.getSize(new Vector3()).length());
  if (grid) grid.position.set(center.x,bounds.min.y-span*.006,center.z);
  if (ground) ground.position.copy(grid.position);
  if (!fit) return;
  const dir = views[preset] ? new Vector3(...views[preset]) : camera.position.clone().sub(controls.target);
  dir.normalize();
  const right = new Vector3().crossVectors(camera.up,dir).normalize();
  const up = new Vector3().crossVectors(dir,right);
  const tan = Math.tan(MathUtils.degToRad(camera.fov/2));
  let distance = 0;
  for (const corner of corners) {
    const p = corner.sub(center);
    const need = Math.max(Math.abs(p.dot(right))/camera.aspect, Math.abs(p.dot(up)));
    distance = Math.max(distance,p.dot(dir)+need*1.26/tan);
  }
  controls.minDistance = span*.06;
  controls.maxDistance = Math.max(span*10,distance*3);
  camera.near = Math.max(.01,span*.0005);
  camera.far = controls.maxDistance+span*3;
  camera.updateProjectionMatrix();
  // Drain any remaining drag before applying a precise preset.
  const damping = controls.enableDamping, rotating = controls.autoRotate;
  controls.enableDamping = controls.autoRotate = false;
  controls.update();
  controls.target.copy(center);
  camera.position.copy(center).addScaledVector(dir,distance);
  controls.update();
  controls.enableDamping = damping;
  controls.autoRotate = rotating;
  state.invalidate?.();
}
