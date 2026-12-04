import * as THREE from 'three';

/* ============================================================
   声音路径可视化
   ============================================================

   从化身（声源）出发的光束：
     · 1 条直达光束：化身 → 听者（相机方向的声音）
     · N 条分区弧线：化身 → 各分区中心，亮度 = 该分区实时权重
       （走到哪个区，那区的光束就亮——「声音在往哪里弹」一眼看懂）

   材质全部 AdditiveBlending + 低透明度（默认 0.2），
   只做发光不做遮挡，不抢场景。透明度与开关由 HUD 控制。
   ============================================================ */

export function createSoundVis(scene, zones, getAvatarPos, getCameraPos) {
  const group = new THREE.Group();
  group.userData.noOutline = true;
  group.visible = false;          // 开关默认关
  let opacity = 0.2;

  // 直达光束：化身 → 相机
  const directGeo = new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(), new THREE.Vector3(),
  ]);
  const directMat = new THREE.LineBasicMaterial({
    color: 0xffe8b8, transparent: true, opacity,
    blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
  });
  const directLine = new THREE.Line(directGeo, directMat);
  directLine.frustumCulled = false;
  group.add(directLine);

  // 分区弧线：每区一条弯曲光束（二次贝塞尔，控制点抬向墙面方向）
  const zoneLines = zones.map((z) => {
    const geo = new THREE.BufferGeometry().setFromPoints(
      new THREE.QuadraticBezierCurve3(
        new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(),
      ).getPoints(24),
    );
    const mat = new THREE.LineBasicMaterial({
      color: 0x7fd8e8, transparent: true, opacity: 0.05,
      blending: THREE.AdditiveBlending, depthWrite: false, toneMapped: false,
    });
    const line = new THREE.Line(geo, mat);
    line.frustumCulled = false;
    group.add(line);
    return { line, mat, zone: z };
  });

  scene.add(group);

  const _a = new THREE.Vector3();
  const _b = new THREE.Vector3();
  const _mid = new THREE.Vector3();

  function update(weights) {
    if (!group.visible) return;
    const ap = getAvatarPos();
    const cp = getCameraPos();

    // 直达束
    _a.set(ap.x, 1.5, ap.z);
    _b.copy(cp);
    const pos = directGeo.attributes.position;
    pos.setXYZ(0, _a.x, _a.y, _a.z);
    pos.setXYZ(1, _b.x, _b.y, _b.z);
    pos.needsUpdate = true;
    directMat.opacity = opacity;

    // 分区弧线：亮度跟权重走
    for (const { line, mat, zone } of zoneLines) {
      const w = weights?.[zone.id] ?? 0;
      mat.opacity = opacity * Math.min(1.6, w * 2.2);   // 权重放大，弱区也隐约可见
      if (mat.opacity < 0.005) { line.visible = false; continue; }
      line.visible = true;
      _a.set(ap.x, 1.5, ap.z);
      _b.set(zone.position[0], 1.6, zone.position[2]);
      // 控制点：中点抬高 1.6m，弧线从头顶弯过去
      _mid.copy(_a).add(_b).multiplyScalar(0.5);
      _mid.y += 1.6;
      const curve = new THREE.QuadraticBezierCurve3(_a.clone(), _mid.clone(), _b.clone());
      const pts = curve.getPoints(24);
      const attr = line.geometry.attributes.position;
      for (let i = 0; i < pts.length; i++) {
        attr.setXYZ(i, pts[i].x, pts[i].y, pts[i].z);
      }
      attr.needsUpdate = true;
    }
  }

  return {
    update,
    setVisible(v) { group.visible = v; },
    setOpacity(v) {
      opacity = Math.max(0.02, Math.min(1, v));
      directMat.opacity = opacity;
      for (const { mat, zone } of zoneLines) mat.opacity = opacity * Math.min(1.6, (zone.weight || 0) * 2.2);
    },
    get visible() { return group.visible; },
    dispose() {
      scene.remove(group);
      directGeo.dispose();
      directMat.dispose();
      zoneLines.forEach((z) => { z.line.geometry.dispose(); z.mat.dispose(); });
    },
  };
}
