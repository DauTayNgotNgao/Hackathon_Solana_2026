import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";

/**
 * Cảnh 3D của buổi diễn tập. Không tự kể chuyện: mọi thứ suy ra từ `DrillView`, tức trạng thái trang đọc từ chain.
 * - Guard: buồng giáp, các phiến xoay như cửa chớp. Bình thường thì hé, lockdown thì khép kín.
 * - Lõi sáng bên trong: mint authority. Vòng 60 vạch dưới sàn: số giây time lock còn lại.
 * - Mũi dao đỏ: đề xuất của kẻ tấn công, tới gần đúng theo time lock. Chim ưng: guardian ký bằng Falcon-512.
 */
export type DrillView = {
  /** Bước 0–8 của trang. */
  step: number;
  /** Phần time lock còn lại, 0–1. */
  timeLeft: number;
  /** Đang ký hoặc chờ xác nhận. */
  busy: boolean;
  /** Đòn tấn công qua được (không mong đợi). */
  breached: boolean;
};
export type LabelName = "authority" | "guard" | "key" | "blade" | "guardian" | "newKey";
export type LabelPlace = { x: number; y: number; show: boolean };

const RED = new THREE.Color("#e01936");
const WHITE = new THREE.Color("#ffffff");
const TIERS = 5;
const PER_TIER = 12;
const SHARDS = 140;
const TICKS = 60;
const CORE = new THREE.Vector3(0, 1.75, 0);
const KEY = new THREE.Vector3(4.7, 1.55, 1.1);
const NEW_KEY = new THREE.Vector3(3.15, 1.3, 2.5);
const FRONT = new THREE.Vector3(0, 0, 3.35); // chỗ đặt nhãn "Guard", trước vòng time lock
const PERCH = new THREE.Vector3(-0.9, 4.75, -0.4);

/** Lò xo một chiều: đủ cho mọi chuyển động ở đây, bị ngắt giữa chừng vẫn mượt. */
class Spring {
  velocity = 0;
  constructor(public value: number, public target = value, private stiffness = 90, private damping = 15) {}
  step(dt: number) {
    this.velocity += ((this.target - this.value) * this.stiffness - this.velocity * this.damping) * dt;
    this.value += this.velocity * dt;
    return this.value;
  }
}

function plateGeometry() {
  // Phiến giáp vát chéo, cùng góc với logo.
  const shape = new THREE.Shape();
  shape.moveTo(-0.36, -0.36);
  shape.lineTo(0.26, -0.36);
  shape.lineTo(0.36, -0.2);
  shape.lineTo(0.36, 0.36);
  shape.lineTo(-0.26, 0.36);
  shape.lineTo(-0.36, 0.2);
  const g = new THREE.ExtrudeGeometry(shape, { depth: 0.07, bevelEnabled: true, bevelSize: 0.025, bevelThickness: 0.025, bevelSegments: 2 });
  g.translate(0, 0, -0.035);
  return g;
}

function buildKey(material: THREE.Material) {
  const key = new THREE.Group();
  const add = (geometry: THREE.BufferGeometry, x: number, y: number) => {
    const mesh = new THREE.Mesh(geometry, material);
    mesh.position.set(x, y, 0);
    mesh.castShadow = true;
    key.add(mesh);
    return mesh;
  };
  const bow = add(new THREE.TorusGeometry(0.42, 0.12, 4, 6), 0, 0.62);
  bow.rotation.z = Math.PI / 6;
  add(new THREE.BoxGeometry(0.17, 1.25, 0.17), 0, -0.4);
  add(new THREE.BoxGeometry(0.4, 0.15, 0.15), 0.2, -0.92);
  add(new THREE.BoxGeometry(0.28, 0.15, 0.15), 0.15, -0.62);
  return key;
}

function triangles(points: number[][]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(points.flat(), 3));
  g.computeVertexNormals();
  return g;
}

/** Chim ưng gấp giấy, mũi hướng về +z. */
function buildFalcon(material: THREE.Material, dark: THREE.Material) {
  const bird = new THREE.Group();
  const nose = [0, 0.02, 0.95], back = [0, 0.2, 0.15], belly = [0, -0.2, 0.1], tail = [0, 0.02, -0.75];
  const l = [-0.2, 0, 0.2], r = [0.2, 0, 0.2];
  const body = new THREE.Mesh(
    triangles([nose, l, back, nose, back, r, nose, belly, l, nose, r, belly, tail, back, l, tail, r, back, tail, l, belly, tail, belly, r]),
    material,
  );
  const fan = new THREE.Mesh(triangles([[0, 0.03, -0.45], [-0.34, 0, -1.2], [0, 0.03, -1.05], [0, 0.03, -0.45], [0, 0.03, -1.05], [0.34, 0, -1.2]]), dark);
  bird.add(body, fan);
  const wings = [-1, 1].map((side) => {
    const wing = new THREE.Group();
    const x = (v: number) => v * side;
    wing.add(
      new THREE.Mesh(triangles([[x(0.1), 0.04, 0.42], [x(1.15), 0.16, 0.28], [x(0.12), 0.02, -0.3], [x(1.15), 0.16, 0.28], [x(0.95), 0.08, -0.3], [x(0.12), 0.02, -0.3]]), material),
      new THREE.Mesh(triangles([[x(1.15), 0.16, 0.28], [x(2.15), 0.04, -0.62], [x(0.95), 0.08, -0.3]]), dark),
    );
    bird.add(wing);
    return wing;
  });
  bird.traverse((o) => (o.castShadow = true));
  return { bird, wings };
}

function glowTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  const paint = ctx.createRadialGradient(64, 64, 0, 64, 64, 64);
  paint.addColorStop(0, "rgb(255 255 255 / .9)");
  paint.addColorStop(0.25, "rgb(255 255 255 / .32)");
  paint.addColorStop(1, "rgb(255 255 255 / 0)");
  ctx.fillStyle = paint;
  ctx.fillRect(0, 0, 128, 128);
  return new THREE.CanvasTexture(canvas);
}

export function createDrillScene(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true, powerPreference: "high-performance" });
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.shadowMap.enabled = true;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#0f1013");
  scene.fog = new THREE.Fog("#0f1013", 15, 30);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  scene.environment = pmrem.fromScene(room, 0.04).texture;
  scene.environmentIntensity = 0.32;
  pmrem.dispose();
  const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 80);

  const sun = new THREE.DirectionalLight("#ffffff", 2.6);
  sun.position.set(-4, 9, 7);
  sun.castShadow = true;
  sun.shadow.mapSize.set(1024, 1024);
  sun.shadow.normalBias = 0.03;
  Object.assign(sun.shadow.camera, { left: -7, right: 7, top: 7, bottom: -7, far: 24 });
  const rim = new THREE.PointLight("#e01936", 0, 14, 1.6);
  rim.position.set(4.2, 2.4, 0.4);
  const inner = new THREE.PointLight("#ffffff", 14, 8, 1.8);
  inner.position.copy(CORE);
  scene.add(sun, rim, inner);

  const floor = new THREE.Mesh(new THREE.CircleGeometry(26, 64), new THREE.MeshStandardMaterial({ color: "#17181c", roughness: 0.62, metalness: 0.35 }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  scene.add(floor);
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(1.75, 1.95, 0.22, 14), new THREE.MeshStandardMaterial({ color: "#26282e", roughness: 0.45, metalness: 0.6 }));
  plinth.position.y = 0.11;
  plinth.receiveShadow = true;
  scene.add(plinth);

  const dummy = new THREE.Object3D();
  const color = new THREE.Color();

  // Vòng time lock.
  const ticks = new THREE.InstancedMesh(new THREE.BoxGeometry(0.07, 0.05, 0.34), new THREE.MeshBasicMaterial(), TICKS);
  for (let i = 0; i < TICKS; i++) {
    const a = (i / TICKS) * Math.PI * 2;
    dummy.position.set(Math.sin(a) * 2.75, 0.03, Math.cos(a) * 2.75);
    dummy.rotation.set(0, a + 0.42, 0);
    dummy.updateMatrix();
    ticks.setMatrixAt(i, dummy.matrix);
    ticks.setColorAt(i, WHITE);
  }
  scene.add(ticks);

  // Lõi: mint authority.
  const glow = glowTexture();
  const halo = (tint: THREE.ColorRepresentation, size: number) => {
    const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: glow, color: tint, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }));
    sprite.scale.setScalar(size);
    return sprite;
  };
  const core = new THREE.Group();
  const bright = new THREE.MeshStandardMaterial({ color: "#ffffff", emissive: "#ffffff", emissiveIntensity: 0.55, roughness: 0.3 });
  const coin = new THREE.Group();
  const disc = new THREE.Mesh(new THREE.CylinderGeometry(0.6, 0.6, 0.14, 6), bright);
  const edge = new THREE.Mesh(new THREE.TorusGeometry(0.74, 0.07, 4, 6), new THREE.MeshStandardMaterial({ color: "#d9dce2", roughness: 0.25, metalness: 0.8 }));
  disc.rotation.x = Math.PI / 2;
  edge.rotation.z = Math.PI / 6;
  coin.add(disc, edge);
  const coreHalo = halo("#ffffff", 3.6);
  core.add(coin, coreHalo);
  core.position.copy(CORE);
  scene.add(core);

  // Giáp.
  const count = TIERS * PER_TIER;
  const armour = new THREE.InstancedMesh(plateGeometry(), new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.34, metalness: 0.25 }), count);
  armour.castShadow = armour.receiveShadow = true;
  armour.frustumCulled = false;
  const plates = Array.from({ length: count }, (_, i) => {
    const tier = Math.floor(i / PER_TIER);
    const angle = ((i % PER_TIER) + (tier % 2) / 2) * ((Math.PI * 2) / PER_TIER);
    return { tier, angle, push: new Spring(0, 0, 130, 9), heat: 0, delay: (tier + ((i * 7) % PER_TIER) / PER_TIER) * 0.09 };
  });
  scene.add(armour);
  // Lõi thép phía trong, chỉ dâng lên khi khoá: khe giữa các phiến thành nét đen, nắp có viền sáng.
  const liner = new THREE.Group();
  const linerBody = new THREE.Mesh(new THREE.CylinderGeometry(1.12, 1.5, 3.3, PER_TIER), new THREE.MeshStandardMaterial({ color: "#0c0d10", roughness: 0.5, metalness: 0.6 }));
  const crown = new THREE.Mesh(new THREE.TorusGeometry(0.66, 0.045, 4, 6), new THREE.MeshBasicMaterial({ color: "#ff2d4b" }));
  crown.rotation.x = Math.PI / 2;
  crown.position.y = 1.67;
  liner.add(linerBody, crown);
  scene.add(liner);
  const built = new Spring(0, 0, 26, 8.5); // 0 = chưa có Guard, 1 = đã dựng
  const shut = new Spring(0, 0, 150, 16); // 0 = hé, 1 = khép kín
  let builtClock = 0;

  // Khoá operator (sẽ bị lộ) và khoá mới.
  const keyMaterial = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.3, metalness: 0.5, emissive: "#e01936", emissiveIntensity: 0 });
  const key = buildKey(keyMaterial);
  const newKey = buildKey(new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.25, metalness: 0.4, emissive: "#ffffff", emissiveIntensity: 0.25 }));
  const keyHalo = halo("#e01936", 4.4);
  key.add(keyHalo);
  scene.add(key, newKey);
  const leaked = new Spring(0, 0, 40, 10);
  const fresh = new Spring(0, 0, 60, 10);

  // Đề xuất của kẻ tấn công.
  const blade = new THREE.Group();
  const steel = new THREE.MeshStandardMaterial({ color: "#e01936", emissive: "#e01936", emissiveIntensity: 0.9, roughness: 0.3, flatShading: true });
  const spike = new THREE.Mesh(new THREE.ConeGeometry(0.2, 1.5, 4), steel);
  spike.rotation.x = Math.PI / 2;
  const guardPiece = new THREE.Mesh(new THREE.OctahedronGeometry(0.27), steel);
  guardPiece.position.z = -0.78;
  guardPiece.scale.set(1.5, 0.45, 0.7);
  const bladeHalo = halo("#e01936", 2.6);
  blade.add(spike, guardPiece, bladeHalo);
  scene.add(blade);
  const bladeSize = new Spring(0, 0, 120, 14);
  const bladeAt = new Spring(0, 0, 24, 10);
  type Strike = { t: number; from: THREE.Vector3; hit: THREE.Vector3; own: boolean };
  let strikes: Strike[] = [];
  const dart = blade.clone();
  dart.visible = false;
  scene.add(dart);

  // Guardian.
  const paper = new THREE.MeshStandardMaterial({ color: "#ffffff", roughness: 0.5, side: THREE.DoubleSide, flatShading: true, emissive: "#ffffff", emissiveIntensity: 0.12 });
  const paperRed = new THREE.MeshStandardMaterial({ color: "#e01936", roughness: 0.5, side: THREE.DoubleSide, flatShading: true, emissive: "#e01936", emissiveIntensity: 0.35 });
  const { bird, wings } = buildFalcon(paper, paperRed);
  scene.add(bird);
  const birdIn = new Spring(0, 0, 22, 8);
  let dive = 9; // giây kể từ lúc lao xuống; lớn = đang lượn
  let flap = 0;
  const wave = new THREE.Mesh(
    new THREE.RingGeometry(0.93, 1, 72),
    new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }),
  );
  wave.rotation.x = -Math.PI / 2;
  wave.position.y = 0.06;
  scene.add(wave);
  let waveAge = 9;

  // Mảnh vỡ.
  const debris = new THREE.InstancedMesh(new THREE.TetrahedronGeometry(0.13), new THREE.MeshStandardMaterial({ emissive: "#e01936", emissiveIntensity: 0.6, color: "#e01936", roughness: 0.4 }), SHARDS);
  debris.frustumCulled = false;
  const shards = Array.from({ length: SHARDS }, () => ({ p: new THREE.Vector3(), v: new THREE.Vector3(), r: Math.random() * 6, life: 0, size: 1 }));
  let nextShard = 0;
  scene.add(debris);

  const view: DrillView = { step: 0, timeLeft: 1, busy: false, breached: false };
  const yaw = new Spring(0.16, 0.16, 8, 5.5);
  const zoom = new Spring(1, 1, 10, 6.2);
  const drag = { yaw: 0, pitch: 0 };
  const breach = new Spring(0, 0, 26, 9);
  let shake = 0;
  let clock = 0;
  let size = { w: 1, h: 1, left: 0, top: 0 };
  /** 0 = đẹp nhất. Mỗi mức giảm số điểm ảnh; mức cuối bỏ luôn bóng đổ. */
  let quality = 0;
  let lit = -1;
  const pixelRatio = () => Math.min(devicePixelRatio || 1, [2, 1.5, 1, 0.75][quality]!);

  const shellRadius = () => 1.62 + (1 - shut.value) * 0.3;
  /** Điểm trên mặt giáp, phía hướng về `from`. */
  const surface = (from: THREE.Vector3) => {
    const d = from.clone().sub(CORE).setY(0).normalize();
    return CORE.clone().addScaledVector(d, shellRadius() + 0.1);
  };

  function impact(at: THREE.Vector3, power: number) {
    const angle = Math.atan2(at.x, at.z);
    for (const p of plates) {
      const da = Math.atan2(Math.sin(p.angle - angle), Math.cos(p.angle - angle)) * 1.7;
      const dy = (p.tier - (TIERS - 1) / 2) * 0.62;
      const force = Math.exp(-(da * da + dy * dy) * 1.6) * power;
      p.push.velocity -= force * 5.5;
      p.heat = Math.min(1, p.heat + force);
    }
    const out = at.clone().sub(CORE).setY(0).normalize();
    for (let i = 0; i < 60 * power; i++) {
      const s = shards[nextShard++ % SHARDS]!;
      s.p.copy(at);
      s.v.set((Math.random() - 0.5) * 5, Math.random() * 4.5 - 0.6, (Math.random() - 0.5) * 5).addScaledVector(out, 1.5 + Math.random() * 5);
      s.life = 1;
      s.size = 0.35 + Math.random() * 1.1;
    }
    shake = 0.16 * power;
  }

  function set(next: DrillView) {
    const before = view.step;
    Object.assign(view, next);
    const s = view.step;
    if (s < before) strikes = [];
    built.target = s >= 1 ? 1 : 0;
    if (s === 0 || (before === 0 && s > 0)) builtClock = 0;
    const locked = s >= 3 && s < 7;
    if (locked && shut.target === 0) {
      dive = 0; // chim ưng lao xuống, chạm tới nơi thì giáp mới khép
    } else if (!locked) {
      shut.target = 0;
    }
    leaked.target = s >= 2 ? 1 : 0;
    fresh.target = s >= 7 ? 1 : 0;
    birdIn.target = s >= 1 ? 1 : 0;
    bladeSize.target = s === 2 || s === 3 ? 1 : 0;
    bladeAt.target = 1 - view.timeLeft;
    breach.target = view.breached ? 1 : 0;
    if (s === 4 && before === 3 && !view.breached) {
      strikes.push({ t: 0, from: blade.position.clone(), hit: surface(KEY), own: true });
      bladeSize.value = 0;
      bladeSize.velocity = 0;
    }
    if (s === 8 && before === 7 && !view.breached) {
      // Khoá cũ thử hai đường: đề xuất mới và thực thi đề xuất cũ.
      for (const [delay, lift] of [[0, 0.7], [0.75, -0.35]] as const) {
        const hit = surface(KEY);
        hit.y += lift;
        strikes.push({ t: -delay, from: KEY.clone(), hit, own: false });
      }
    }
    yaw.target = [0.34, 0.16, 0.3, -0.12, 0.2, -0.05, 0.05, 0.3, 0.1][s] ?? 0.1;
    zoom.target = [0.95, 1, 1, 0.98, 0.98, 0.97, 1, 1.03, 1.03][s] ?? 1;
  }

  function step(dt: number) {
    clock += dt;
    builtClock += dt;
    for (const s of [built, shut, leaked, fresh, bladeSize, bladeAt, birdIn, yaw, zoom, breach]) s.step(dt);
    shake = Math.max(0, shake - dt * 0.5);

    // Lõi. Nếu đòn tấn công qua được, lõi bị kéo ra chỗ khoá đã lộ.
    core.position.lerpVectors(CORE, KEY.clone().setY(2.9), Math.max(0, breach.value));
    core.position.y += Math.sin(clock * 1.1) * 0.05;
    coin.rotation.y = Math.sin(clock * 0.6) * 0.55;
    const alarm = view.step === 2 ? 0.5 + 0.5 * Math.sin(clock * 5) : 0;
    const proven = view.step === 5 ? 0.5 + 0.5 * Math.sin(clock * 3) : 0;
    inner.intensity = 10 + proven * 22 + shut.value * 14;
    (coreHalo.material as THREE.SpriteMaterial).opacity = 0.35 + proven * 0.4;
    rim.intensity = leaked.value * (view.step === 2 ? 26 + alarm * 34 : 14);

    // Giáp.
    plates.forEach((p, i) => {
      const grow = THREE.MathUtils.clamp(built.value * 1.0 - (view.step === 1 ? Math.max(0, p.delay - builtClock) * 3 : 0), 0, 1.15);
      p.push.step(dt);
      p.heat = Math.max(0, p.heat - dt * 0.9);
      const mid = (TIERS - 1) / 2;
      const taper = 1 - (p.tier / (TIERS - 1)) * 0.24 * shut.value;
      const drift = p.angle + p.tier * 0.16 * shut.value + clock * 0.12 * (p.tier % 2 ? 1 : -1) * (1 - shut.value);
      const radius = shellRadius() * taper + (i % 2) * 0.09 * shut.value + (1 - grow) * 4 + p.push.value + breach.value * 0.9;
      dummy.position.set(Math.sin(drift) * radius, CORE.y + (p.tier - mid) * (0.7 + (1 - shut.value) * 0.05) + (1 - grow) * (p.tier - 1), Math.cos(drift) * radius);
      dummy.rotation.set(0, 0, 0);
      dummy.rotation.order = "YXZ";
      dummy.rotation.y = drift + (1 - shut.value) * 1.24 + shut.value * 0.1 + (1 - grow) * 3;
      dummy.rotation.x = -0.13 * shut.value;
      dummy.scale.setScalar(Math.max(0.0001, grow * (0.88 + shut.value * (0.2 - p.tier * 0.045))));
      dummy.updateMatrix();
      armour.setMatrixAt(i, dummy.matrix);
      armour.setColorAt(i, color.copy(WHITE).multiplyScalar(0.72 + shut.value * 0.28).lerp(RED, Math.min(1, p.heat + breach.value * 0.8)));
    });
    liner.visible = shut.value > 0.03;
    liner.scale.y = Math.max(0.001, shut.value);
    liner.position.y = 0.2 + 1.65 * shut.value;
    armour.instanceMatrix.needsUpdate = true;
    armour.instanceColor!.needsUpdate = true;

    // Vòng time lock: vạch tắt dần theo số giây còn lại.
    const running = view.step === 2 || view.step === 3;
    const left = running ? Math.ceil(view.timeLeft * TICKS - 0.001) : 0;
    const state = left * 2 + (view.step === 2 ? 1 : 0);
    if (state !== lit) {
      lit = state;
      for (let i = 0; i < TICKS; i++) {
        ticks.setColorAt(i, color.set(i < left ? (view.step === 2 ? "#ff2d4b" : "#ffffff") : "#3a3c43"));
      }
      ticks.instanceColor!.needsUpdate = true;
    }

    // Khoá.
    const jitter = view.step === 2 ? Math.max(0, Math.sin(clock * 3.1)) * 0.035 : 0;
    const retired = fresh.value;
    key.position.set(KEY.x + (Math.random() - 0.5) * jitter, KEY.y + Math.sin(clock * 1.4) * 0.07 - retired * 0.35, KEY.z - retired * 1.5);
    key.rotation.set(0, clock * 0.5, retired * 0.5);
    key.scale.setScalar(1 - retired * 0.25);
    keyMaterial.color.copy(WHITE).lerp(RED, leaked.value);
    keyMaterial.emissiveIntensity = leaked.value * (0.55 - retired * 0.35 + alarm * 0.5);
    (keyHalo.material as THREE.SpriteMaterial).opacity = leaked.value * (0.4 - retired * 0.25);
    newKey.visible = fresh.value > 0.01;
    newKey.scale.setScalar(Math.max(0.0001, fresh.value));
    newKey.position.copy(NEW_KEY).setY(NEW_KEY.y + Math.sin(clock * 1.4 + 1) * 0.07);
    newKey.rotation.y = clock * 0.6;

    // Mũi dao: đi từ khoá tới sát giáp đúng theo time lock.
    const start = KEY.clone().setY(CORE.y);
    const near = surface(KEY);
    near.addScaledVector(start.clone().sub(near).normalize(), 0.9);
    blade.visible = bladeSize.value > 0.01;
    blade.position.lerpVectors(start.clone().lerp(near, 0.36), near, THREE.MathUtils.clamp(bladeAt.value, 0, 1));
    blade.position.y += Math.sin(clock * 9) * 0.012;
    blade.lookAt(CORE);
    blade.rotateZ(clock * 1.4);
    blade.scale.setScalar(Math.max(0.0001, bladeSize.value));

    // Đòn đánh vào giáp.
    dart.visible = false;
    for (const s of strikes) {
      s.t += dt;
      if (s.t < 0) continue;
      const wind = 0.28;
      const k = s.t < wind ? -0.25 * Math.sin((s.t / wind) * Math.PI) : Math.pow((s.t - wind) / 0.16, 2);
      if (k >= 1) {
        impact(s.hit, s.own ? 1 : 0.7);
        s.t = 99;
        continue;
      }
      dart.visible = true;
      dart.position.lerpVectors(s.from, s.hit, k);
      dart.lookAt(s.hit);
      dart.scale.setScalar(s.own ? 1 : 0.75);
    }
    strikes = strikes.filter((s) => s.t < 90);

    // Chim ưng: lượn, rồi lao xuống ra lệnh lockdown.
    dive += dt;
    const locked = view.step >= 3 && view.step < 7;
    if (locked && shut.target === 0 && dive > 0.42) {
      shut.target = 1;
      waveAge = 0;
      shake = 0.1;
    }
    const swoop = dive < 1.7 ? Math.sin(Math.min(1, dive < 0.42 ? dive / 0.84 : 0.5 + (dive - 0.42) / 2.56) * Math.PI) : 0;
    const signing = view.busy && (view.step === 2 || view.step === 5) ? 1 : 0;
    flap += dt * (2.2 + signing * 9 + swoop * 5);
    const circle = clock * 0.35;
    bird.position.set(
      PERCH.x + Math.sin(circle) * 0.4 + swoop * 1.5,
      PERCH.y + Math.sin(clock * 0.9) * 0.12 - swoop * 0.75 + (1 - birdIn.value) * 5,
      PERCH.z + Math.cos(circle) * 0.3 + swoop * 0.9,
    );
    bird.rotation.set(0.62 + swoop * 0.5, 0.7 + Math.sin(circle) * 0.25, -0.3 + Math.sin(circle) * 0.12);
    bird.scale.setScalar(1.02);
    wings.forEach((w, i) => (w.rotation.z = (i ? 1 : -1) * (0.3 + Math.sin(flap) * 0.26 + swoop * 0.55)));
    paper.emissiveIntensity = 0.12 + signing * (0.35 + 0.25 * Math.sin(clock * 12));

    waveAge += dt;
    wave.scale.setScalar(1.6 + waveAge * 7.5);
    (wave.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.75 - waveAge * 0.85);
    wave.visible = waveAge < 1;

    shards.forEach((s, i) => {
      if (s.life > 0) {
        s.v.y -= 9.5 * dt;
        s.p.addScaledVector(s.v, dt);
        if (s.p.y < 0.05) {
          s.p.y = 0.05;
          s.v.multiplyScalar(0.35);
          s.v.y *= -1;
        }
        s.life -= dt * 0.42;
      }
      dummy.position.copy(s.p);
      dummy.rotation.set(s.r + s.life * 9, s.r * 2 + s.life * 7, 0);
      dummy.scale.setScalar(s.life > 0 ? s.size * Math.min(1, s.life * 2.2) : 0.0001);
      dummy.updateMatrix();
      debris.setMatrixAt(i, dummy.matrix);
    });
    debris.instanceMatrix.needsUpdate = true;
  }

  function place() {
    // Vùng nhìn thấy là phần canvas không bị khung chữ che; camera lùi đủ xa để cảnh lọt vào vùng đó.
    const w = Math.max(1, size.w - size.left);
    const h = Math.max(1, size.h - size.top);
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * (h / size.h);
    const distance = Math.max(3.25 / half, 4.75 / (half * (w / h))) * zoom.value;
    const a = yaw.value + drag.yaw;
    const pitch = THREE.MathUtils.clamp(0.24 + drag.pitch, 0.06, 0.9);
    const focus = new THREE.Vector3(1.45, 2.45, 0);
    camera.position.set(
      focus.x + Math.sin(a) * Math.cos(pitch) * distance + (Math.random() - 0.5) * shake,
      focus.y + Math.sin(pitch) * distance + (Math.random() - 0.5) * shake,
      focus.z + Math.cos(a) * Math.cos(pitch) * distance,
    );
    camera.lookAt(focus);
    camera.setViewOffset(size.w, size.h, -size.left / 2, -size.top / 2, size.w, size.h);
    camera.updateMatrixWorld();
  }

  const spot = new THREE.Vector3();
  function label(name: LabelName): LabelPlace {
    const s = view.step;
    const [at, dy, show]: [THREE.Vector3, number, boolean] = {
      authority: [core.position, s === 0 ? 1.15 : 0, s === 0 || view.breached] as [THREE.Vector3, number, boolean],
      guard: [FRONT, 0, s >= 1] as [THREE.Vector3, number, boolean],
      key: [key.position, -1.35, true] as [THREE.Vector3, number, boolean],
      blade: [blade.position, 0.62, s === 2 || s === 3] as [THREE.Vector3, number, boolean],
      guardian: [bird.position, 1.05, s >= 1] as [THREE.Vector3, number, boolean],
      newKey: [NEW_KEY, -1.3, s >= 7] as [THREE.Vector3, number, boolean],
    }[name];
    spot.copy(at);
    spot.y += dy;
    spot.project(camera);
    return { x: THREE.MathUtils.clamp(((spot.x + 1) / 2) * size.w, size.left + 60, size.w - 60), y: THREE.MathUtils.clamp(((1 - spot.y) / 2) * size.h, 18, size.h - 20), show };
  }

  return {
    set,
    step,
    render() {
      place();
      renderer.render(scene, camera);
    },
    label,
    resize(w: number, h: number, left: number, top: number) {
      size = { w, h, left, top };
      renderer.setPixelRatio(pixelRatio());
      renderer.setSize(w, h, false);
      // Phần nằm dưới khung chữ không ai thấy (cạnh chéo rộng 84px), nên không vẽ.
      const hidden = Math.max(0, left - 88);
      renderer.setScissorTest(hidden > 0);
      renderer.setScissor(hidden, 0, w - hidden, h);
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
    },
    /** Biên dịch sẵn mọi shader, kể cả của vật đang ẩn, để không khựng đúng lúc va chạm. */
    prepare: () => renderer.compileAsync(scene, camera),
    /** Hạ một mức chất lượng. Trả về false nếu đã ở mức thấp nhất. */
    lower() {
      if (quality === 3) return false;
      const before = pixelRatio();
      do quality++;
      while (quality < 3 && pixelRatio() === before);
      if (quality === 3) sun.castShadow = false;
      this.resize(size.w, size.h, size.left, size.top);
      return true;
    },
    turn(dx: number, dy: number) {
      drag.yaw = THREE.MathUtils.clamp(drag.yaw - dx * 0.006, -1.1, 1.1);
      drag.pitch = THREE.MathUtils.clamp(drag.pitch + dy * 0.004, -0.18, 0.6);
    },
    dispose() {
      scene.traverse((o) => {
        const mesh = o as THREE.Mesh;
        mesh.geometry?.dispose();
        for (const m of [mesh.material].flat()) m?.dispose();
      });
      glow.dispose();
      room.dispose();
      scene.environment?.dispose();
      renderer.dispose();
    },
  };
}
export type DrillScene = ReturnType<typeof createDrillScene>;
