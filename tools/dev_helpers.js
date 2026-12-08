// Temporary console helpers for tuning the BIOGLOW autopilot (dev only).
export async function install() {
  const s = window.__sim;
  const THREE = await import('/node_modules/three/build/three.module.js');
  const B = await import('/src/program/blocks.ts');
  const r = (v) => Math.round(v * 1000);
  window.__box = (obj) => { obj.updateMatrixWorld(true); const b = new THREE.Box3().setFromObject(obj); return [r(b.min.x), r(b.max.x), r(b.min.z), r(b.max.z), r(b.min.y), r(b.max.y)]; };
  const full = B.compileBlocksToJs({ version: 1, name: 'x', blocks: [B.createBlock('nav_init', { x: 0, z: 0, yaw: 0 })] });
  window.__pre = full.split('\n').filter((l) => !l.includes('__step') && !l.includes('hub.resetYaw(); _rx')).join('\n');
  window.__resetField = async () => { await s.runProgram('', 0.01); };
  window.TH = () => { const q = s.robot.body.rotation(); const fx = 1 - 2 * (q.y * q.y + q.z * q.z), fz = 2 * (q.x * q.z - q.w * q.y); return +(Math.atan2(fz, fx) * 180 / Math.PI).toFixed(1); };
  window.MB = (id) => { const m = s.models.find((m) => m.def.id === id); const b = window.__box(m.object); return [Math.round((b[0] + b[1]) / 2), Math.round((b[2] + b[3]) / 2), b[5]]; };
  window.DB = (id) => { const [m, n] = id.split('/'); const p = s.decor.pieces.find((p) => p.model === m && p.name === (n || 'base')); const b = window.__box(p.group); const t = p.body.translation(); return { c: [Math.round((b[0] + b[1]) / 2), Math.round((b[2] + b[3]) / 2)], moved: Math.round(Math.hypot(t.x - p.start.x, t.y - p.start.y, t.z - p.start.z) * 1000) }; };
  window.SC = () => { const sh = s.match.score(); return sh.missions.map((m) => m.mission.id + ':' + m.points + (m.blockedByEquipment ? '!' : '')).join(' ') + ' | ' + sh.total; };
  // Run code from the true robot pose (or a given pose); odometry is seeded with the truth.
  window.T = async (x, z, deg, code, max = 30, reset = true) => {
    if (reset) await window.__resetField();
    if (x != null) s.robot.reset({ x: x / 1000, z: z / 1000, theta: -deg * Math.PI / 180 });
    const p = s.robot.drive.pose; const h = window.TH();
    const res = await s.runProgram(window.__pre + `\nhub.resetYaw(); _rx=${p.x * 1000}; _rz=${p.z * 1000}; _yawBias=${h}\ndrive.settings({ speed: 300, turnRate: 150, useGyro: true })\n` + code, max, true);
    const q = s.robot.drive.pose;
    return { state: res.state, t: res.time, log: res.log.slice(-4), pose: [r(q.x), r(q.z), window.TH()] };
  };
  const D = await import('/src/editor/design.ts'); const PL = await import('/src/parts/PartLibrary.ts');
  const cd = D.championDesign(); const parts = cd.parts.map((p) => (p.part === '32316' && p.color === 4) ? { ...p, part: '40490', pos: [140, p.pos[1], p.pos[2]] } : p);
  await PL.PartLibrary.loadAll([...new Set(parts.map((p) => p.part))]); window.__bioDesign = { ...cd, parts };
  s.setRobot(s.designToConfig(window.__bioDesign).config);
  s.match.setCustomPose({ x: -0.680, z: 0.484, theta: Math.PI / 2 });
  return 'ok';
}

// Run named prototype segments from a real reset (honest odometry). `upto` = last segment name.
export async function runProto(names, max = 160) {
  const s = window.__sim;
  const txt = await (await fetch('/tools/dev_program.txt?t=' + Date.now())).text();
  const P = { SEGMENTS: {} };
  for (const part of txt.split(/^### /m).slice(1)) { const i = part.indexOf(String.fromCharCode(10)); P.SEGMENTS[part.slice(0, i).trim()] = part.slice(i + 1); }
  P.SQUARE = P.SEGMENTS.lib;
  // checkpoint marker: print true-vs-odometry after each segment
  names = [...names]; const first = names[0].startsWith('start') ? names.shift() : 'start';
  const code = P.SQUARE + P.SEGMENTS[first] +'\n' +
    names.map((n) => P.SEGMENTS[n] + `\nprint('@${n}', tp(), Math.round(time()/100)/10)\n`).join('\n');
  window.__marks = [];
  const res = await s.runProgram(code, max);
  const q = s.robot.drive.pose;
  return { state: res.state, t: res.time, log: res.log, pose: [Math.round(q.x * 1000), Math.round(q.z * 1000), window.TH()], sc: window.SC() };
}
export async function setStart(x, z, h) { window.__sim.match.setCustomPose({ x: x / 1000, z: z / 1000, theta: -h * Math.PI / 180 }); }
