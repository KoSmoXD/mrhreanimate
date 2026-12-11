// Standard head/torso attachment locations on the bundled R6 preview dummy.
const anchors = new Map(Object.entries({
  HatAttachment: ['Head', 0, .6, 0], HairAttachment: ['Head', 0, .6, 0],
  FaceFrontAttachment: ['Head', 0, 0, -.6], FaceCenterAttachment: ['Head', 0, 0, 0],
  NeckAttachment: ['Torso', 0, 1, 0], BodyFrontAttachment: ['Torso', 0, 0, -.5],
  BodyBackAttachment: ['Torso', 0, 0, .5], WaistFrontAttachment: ['Torso', 0, -1, -.5],
  WaistCenterAttachment: ['Torso', 0, -1, 0], WaistBackAttachment: ['Torso', 0, -1, .5],
  LeftCollarAttachment: ['Torso', -1, 1, 0], RightCollarAttachment: ['Torso', 1, 1, 0],
  LeftShoulderAttachment: ['Left Arm', 0, 1, 0], RightShoulderAttachment: ['Right Arm', 0, 1, 0],
  LeftGripAttachment: ['Left Arm', 0, -1, 0], RightGripAttachment: ['Right Arm', 0, -1, 0],
  LeftFootAttachment: ['Left Leg', 0, -1, 0], RightFootAttachment: ['Right Leg', 0, -1, 0],
}));
export const hasR6Attachment = name => anchors.has(name);

export function makeRigidPreview(THREE, model) {
  const [part, ax, ay, az] = anchors.get(model.attachment);
  const [x,y,z,a,b,c,d,e,f,g,h,i] = model.transform;
  const offset = new THREE.Matrix4().set(a,b,c,x,d,e,f,y,g,h,i,z,0,0,0,1).invert();
  offset.premultiply(new THREE.Matrix4().makeTranslation(ax,ay,az));
  let geometry;
  if (model.shape === 'ball') geometry = new THREE.SphereGeometry(.5, 12, 8);
  else if (model.shape === 'cylinder') {
    geometry = new THREE.CylinderGeometry(.5, .5, 1, 12);
    geometry.rotateZ(Math.PI / 2);
  } else geometry = new THREE.BoxGeometry(1,1,1);
  geometry.scale(...model.size);
  return {part, offset, geometry, color: new THREE.Color(...model.color)};
}
