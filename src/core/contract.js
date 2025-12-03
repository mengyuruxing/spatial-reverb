export const CAMERA = Object.freeze({
  fov: 80,
  near: 0.12,
  far: 90,
  eyeHeight: 1.62,
  walkSpeed: 2.35,
  runSpeed: 4.1,
  lookSensitivity: 0.0016,
});

export const PALETTE = Object.freeze({
  sky: 0xdfe6f6,
  // 石材不再用近白色（0xf2eff1）。近白的 albedo 在 toon 光照下只要系数略过 1
  // 就顶到 255，整面墙变成一片纯白，失去色相与层次——这是"塑料感"的主要来源。
  // 降到中明度，让光照把亮度提上去，画面才有明暗过渡。
  stone: 0xcfc9d6,
  stoneDark: 0x7d769a,
  mortar: 0xa9a2ba,
  wood: 0x8a6650,
  woodDark: 0x4a3a32,
  gold: 0xd8a844,
  window: 0x6cc4dc,
  cloth: 0x6a5570,
  soil: 0x9c7c63,
  outline: 0x35304a,
  light: 0xfff6e2,
  fill: 0x8098c8,
});

// Every scene module exports buildScene(). It returns:
// {
//   group: THREE.Group,
//   colliders: [{minX,maxX,minZ,maxZ}],
//   zones: [{id,label,position:[x,y,z],radius,influence}],
//   spawn: [x,y,z],
//   yaw: number,
//   eyeHeight?: number,
//   update?: (time,dt)=>void
// }
// Zone coordinates are on the floor plane; audio weights use x/z distance.
export const SCENE_CONTRACT = Object.freeze({
  colliderFields: ['minX', 'maxX', 'minZ', 'maxZ'],
  zoneFields: ['id', 'label', 'position', 'radius', 'influence'],
});
