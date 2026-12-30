import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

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
const PERCH = new THREE.Vector3(0.1, 4.72, -0.2); // tâm vòng lượn của guardian
const ORBIT = { x: 1.65, z: 1.45 }; // hai bán kính của vòng lượn; rộng ngang để thấy rõ chim đang bay tới
const DIVE = 0.6; // giây từ lúc lao tới lúc giáp bắt đầu khép
const STRIKE = new THREE.Vector3(0.2, 4.55, 0.25); // nơi nó hãm lại để ra lệnh lockdown, ngay trên chỗ đậu
const ROOF = 3.52; // mặt trên của Guard khi đã khép
const LEG = 0.42; // từ khớp chân tới vuốt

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
  // Gộp thành một lưới: mỗi lưới riêng tốn hai lệnh vẽ mỗi khung hình (hình và bóng).
  const parts = [
    new THREE.TorusGeometry(0.42, 0.12, 4, 6).rotateZ(Math.PI / 6).translate(0, 0.62, 0),
    new THREE.BoxGeometry(0.17, 1.25, 0.17).translate(0, -0.4, 0),
    new THREE.BoxGeometry(0.4, 0.15, 0.15).translate(0.2, -0.92, 0),
    new THREE.BoxGeometry(0.28, 0.15, 0.15).translate(0.15, -0.62, 0),
  ];
  const mesh = new THREE.Mesh(mergeGeometries(parts), material);
  mesh.castShadow = true;
  const key = new THREE.Group();
  key.add(mesh);
  return key;
}

function triangles(points: number[][]) {
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(points.flatMap((p) => p.slice(0, 3)), 3));
  g.computeVertexNormals();
  return g;
}

/** x, y, z và (chỉ với cánh) vị trí dọc sải cánh mà điểm đó bám theo. */
type Point = [number, number, number, number?];

/** Thân tròn nhiều cạnh, nối qua các lát cắt [z, bán kính ngang, bán kính dọc, độ cao]. `from`–`to`: phần cung được vẽ. */
function loft(rings: [number, number, number, number][], from = 0, to = 1, sides = 10) {
  const at = ([z, rx, ry, y]: [number, number, number, number], k: number): Point => {
    const a = (from + (to - from) * (k / sides)) * Math.PI * 2;
    return [Math.cos(a) * rx, y + Math.sin(a) * ry, z];
  };
  const points: Point[] = [];
  for (let n = 0; n + 1 < rings.length; n++) {
    for (let k = 0; k < sides; k++) {
      const a = at(rings[n]!, k), b = at(rings[n]!, k + 1), c = at(rings[n + 1]!, k), d = at(rings[n + 1]!, k + 1);
      points.push(a, b, c, b, d, c);
    }
  }
  return points;
}

/** Một chiếc lông có sống giữa, chĩa theo góc `turn` (0 = ra ngoài, 90° = về phía đuôi). Phần ngọn tách riêng để tô đỏ. */
function feather(base: Point[], tip: Point[], root: Point, turn: number, length: number, width: number, split: number) {
  const dx = Math.cos(turn), dz = -Math.sin(turn);
  const at = (along: number, across: number, lift: number): Point => {
    const x = root[0] + dx * along - dz * across;
    return [x, root[1] + lift, root[2] + dz * along + dx * across, root[0] + (x - root[0]) * 0.3]; // ngọn lông trễ hơn gốc một chút
  };
  const w = width / 2, cut = length * split;
  const r0 = at(0, 0, 0.012), m = at(cut, 0, 0.03), end = at(length, -w * 0.5, 0);
  const a1 = at(length * 0.2, w, 0), b1 = at(length * 0.2, -w, 0), a2 = at(cut, w, 0), b2 = at(cut, -w, 0);
  base.push(r0, a1, m, a1, a2, m, r0, m, b1, b1, m, b2);
  tip.push(m, a2, end, m, end, b2);
}

/** Chim cắt lớn (loài của chữ ký Falcon), mũi hướng về +z. Cánh có chuỗi xương dọc sải nên uốn liền, không gãy khúc. */
function buildFalcon(material: THREE.Material) {
  const bird = new THREE.Group();
  const white = new THREE.Color("#ffffff"), grey = new THREE.Color("#b9bec9"), red = RED, ink = new THREE.Color("#101114");
  // Màu nằm ở đỉnh nên cả con chim dùng chung một vật liệu; mỗi khớp cử động được chỉ là một lưới.
  const pieces = new Map<THREE.Object3D, THREE.BufferGeometry[]>();
  const put = (parent: THREE.Object3D, source: THREE.BufferGeometry, tint: THREE.Color) => {
    const g = source.index ? source.toNonIndexed() : source;
    g.deleteAttribute("uv");
    const n = g.getAttribute("position").count;
    g.setAttribute("color", new THREE.Float32BufferAttribute(Array.from({ length: n }, () => tint.toArray()).flat(), 3));
    pieces.set(parent, [...(pieces.get(parent) ?? []), g]);
  };
  /** Gắn lưới vào chuỗi xương: mỗi điểm chia trọng số cho hai xương kề vị trí của nó. */
  const skin = (list: THREE.BufferGeometry[], bones: THREE.Bone[], place: (n: number) => number) => {
    const g = mergeGeometries(list);
    const index: number[] = [], weight: number[] = [];
    for (let n = 0; n < g.getAttribute("position").count; n++) {
      const at = THREE.MathUtils.clamp(place(n), 0, bones.length - 1);
      const k = Math.min(bones.length - 2, Math.floor(at));
      index.push(k, k + 1, 0, 0);
      weight.push(1 - (at - k), at - k, 0, 0);
    }
    g.setAttribute("skinIndex", new THREE.Uint16BufferAttribute(index, 4));
    g.setAttribute("skinWeight", new THREE.Float32BufferAttribute(weight, 4));
    const mesh = new THREE.SkinnedMesh(g, material);
    mesh.castShadow = true;
    mesh.frustumCulled = false;
    mesh.add(bones[0]!);
    bird.add(mesh);
    mesh.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton(bones));
  };
  const add = (parent: THREE.Object3D, points: Point[], tint: THREE.Color, side = 1) =>
    put(parent, triangles(points.map(([x, y, z]) => [x * side, y, z])), tint);
  add(bird, loft([[-0.72, 0.03, 0.03, 0.02], [-0.42, 0.13, 0.1, 0], [-0.05, 0.23, 0.2, -0.01], [0.28, 0.25, 0.23, -0.01], [0.52, 0.18, 0.18, 0.04], [0.68, 0.17, 0.17, 0.09], [0.84, 0.15, 0.15, 0.1], [0.95, 0.08, 0.09, 0.08]]), white);
  // Mũ đỏ trên đầu và vệt sẫm dưới mắt, nét riêng của chim cắt.
  add(bird, loft([[0.4, 0.05, 0.04, 0.2], [0.55, 0.185, 0.185, 0.055], [0.68, 0.185, 0.185, 0.09], [0.84, 0.165, 0.165, 0.1], [0.96, 0.07, 0.08, 0.1]], 0.02, 0.48), red);
  for (const x of [-1, 1]) {
    add(bird, [[0.172, 0.12, 0.8], [0.176, 0.1, 0.66], [0.15, -0.05, 0.72]], ink, x);
    put(bird, new THREE.SphereGeometry(0.034, 8, 6).translate(x * 0.142, 0.135, 0.855), ink);
  }
  // Mỏ quặp.
  add(bird, loft([[0.92, 0.075, 0.075, 0.075], [1.02, 0.058, 0.06, 0.065], [1.1, 0.034, 0.045, 0.03], [1.12, 0.004, 0.006, -0.055]], 0, 1, 6), ink);

  const STEP = 0.25; // khoảng cách hai xương dọc sải cánh
  const wings = [-1, 1].map((side) => {
    const cover: Point[] = [], under: Point[] = [], tip: Point[] = [];
    // Xương cánh, dày ở mép trước, thon dần ra ngoài.
    cover.push(...loft([[-0.08, 0.5, 0.02, 0], [0.06, 0.5, 0.055, 0], [0.16, 0.44, 0.02, 0]], 0, 1, 8).map(([x, y, z]): Point => [x + 0.42, y, z + x * 0.13, x + 0.42]));
    for (const [x, y, z] of [[0, 0.05, 0.16], [0.36, 0.035, 0.07], [0, 0.03, -0.14], [0.36, 0.035, 0.07], [0.72, 0.02, -0.02], [0, 0.03, -0.14], [0, 0.05, 0.16], [0, -0.03, -0.02], [0.72, 0.02, -0.02]] as const) {
      cover.push([x + 0.86, y, z + 0.12, x + 0.86]);
    }
    // Lông thứ cấp, rồi lớp lông phủ ngắn đè lên.
    for (let k = 0; k < 7; k++) feather(under, tip, [0.02 + k * 0.13, -0.012 - k * 0.003, 0.02 + k * 0.018], 1.62 - k * 0.055, 0.66 + k * 0.012, 0.19, 0.84);
    for (let k = 0; k < 6; k++) feather(cover, cover, [0.05 + k * 0.145, 0.035 + k * 0.002, 0.1 + k * 0.018], 1.6 - k * 0.06, 0.36, 0.2, 0.7);
    // Lông sơ cấp xoè như ngón tay.
    for (let k = 0; k < 8; k++) feather(under, tip, [0.89 + k * 0.085, -0.01 - k * 0.004, 0.15 - k * 0.006], 1.32 - k * 0.135, 0.74 + k * 0.075, 0.17 - k * 0.006, 0.52);
    for (let k = 0; k < 5; k++) feather(cover, cover, [0.88 + k * 0.12, 0.04, 0.2 - k * 0.018], 1.3 - k * 0.17, 0.36, 0.17, 0.7);
    const holder = new THREE.Group();
    for (const [points, tint] of [[cover, white], [under, grey], [tip, red]] as const) add(holder, points, tint, side);
    const bones = Array.from({ length: 8 }, (_, k) => {
      const bone = new THREE.Bone();
      bone.position.set(side * (k ? STEP : 0.16), k ? 0 : 0.08, k ? 0 : 0.2);
      bone.rotation.order = "YZX";
      return bone;
    });
    bones.forEach((bone, k) => k && bones[k - 1]!.add(bone));
    const list = pieces.get(holder)!;
    pieces.delete(holder);
    for (const g of list) g.translate(side * 0.16, 0.08, 0.2);
    const stations = [...cover, ...under, ...tip].map((q) => q[3]! / STEP);
    skin(list, bones, (n) => stations[n]!);
    return { side, bones };
  });

  const tail = [-3, -2, -1, 0, 1, 2, 3].map((k) => {
    const base: Point[] = [], tip: Point[] = [];
    feather(base, tip, [0, 0.03 - Math.abs(k) * 0.008, 0], Math.PI / 2, 0.8 - Math.abs(k) * 0.03, 0.15, 0.74);
    const plume = new THREE.Group();
    plume.position.set(k * 0.012, 0, -0.5);
    add(plume, base, k % 2 ? grey : white);
    add(plume, tip, red);
    bird.add(plume);
    return { k, plume };
  });

  // Chân gập dưới bụng, chỉ duỗi ra khi bổ nhào.
  const legs = [-1, 1].map((side) => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.12, -0.14, 0.02);
    put(leg, new THREE.CylinderGeometry(0.05, 0.025, 0.3, 6).translate(0, -0.15, 0), white);
    for (const turn of [-0.6, 0, 0.6, Math.PI]) {
      const claw = new THREE.Object3D();
      claw.position.set(Math.sin(turn) * 0.07, -0.34, Math.cos(turn) * 0.07);
      claw.rotation.set(Math.PI - 0.75 * Math.cos(turn), 0, 0.75 * Math.sin(turn));
      claw.updateMatrix();
      put(leg, new THREE.ConeGeometry(0.026, 0.2, 5).applyMatrix4(claw.matrix), ink);
    }
    bird.add(leg);
    return leg;
  });

  // Thân và đầu: cổ là khớp mềm, để đầu giữ yên và nhìn quanh được khi thân nghiêng.
  const spine = new THREE.Bone(), head = new THREE.Bone();
  head.position.set(0, 0.06, 0.52);
  head.rotation.order = "YXZ";
  spine.add(head);
  const trunk = pieces.get(bird)!;
  pieces.delete(bird);
  const depth = trunk.flatMap((g) => {
    const at = g.getAttribute("position");
    return Array.from({ length: at.count }, (_, n) => THREE.MathUtils.smoothstep(at.getZ(n), 0.4, 0.68));
  });
  skin(trunk, [spine, head], (n) => depth[n]!);
  for (const [parent, list] of pieces) parent.add(new THREE.Mesh(mergeGeometries(list), material)); // đuôi và chân: quá nhỏ để thấy bóng

  /**
   * `beat`: pha vỗ cánh. `power`: 0 = lượn, 1 = vỗ mạnh. `fold`: cụp cánh để lao. `flare`: hãm, xoè đuôi, duỗi vuốt.
   * `rest`: xếp cánh dọc thân. `stand`: chân đứng thẳng, dài đúng `reach` để vuốt bám yên một chỗ dù thân nhún.
   * `steer`: đang vòng sang bên nào. `look`: hướng đầu so với thân [ngang, dọc, nghiêng].
   */
  function pose(beat: number, power: number, fold: number, flare: number, steer: number, look: readonly [number, number, number], rest: number, stand: number, reach: number, pitch: number) {
    const up = Math.max(0, -Math.sin(beat)) * power; // đang kéo cánh lên: co cổ tay lại cho nhẹ
    const down = Math.max(0, Math.sin(beat)) * power;
    for (const { side, bones } of wings) {
      bones.forEach((bone, k) => {
        const u = k / 7;
        // Sóng chạy từ vai ra ngọn: ngọn cánh luôn trễ hơn vai.
        const lift = k === 0
          ? 0.14 + Math.cos(beat) * power * 0.5 + flare * 0.42 - fold * 0.12
          : -0.012 + Math.cos(beat - 0.45 - u * 1.5) * power * 0.12 + down * u * 0.05 + (1 - power) * u * 0.035 + flare * 0.03;
        const wrist = k === 3 || k === 4 ? 0.5 : 0;
        const sweep = k === 0 ? fold * 0.5 - flare * 0.12 - up * 0.1 : wrist * (fold * 1.05 + up * 0.5 + 0.12) + u * 0.02;
        const twist = k === 0 ? down * 0.16 - up * 0.2 - flare * 0.35 + steer * side * 0.1 : (down * 0.03 - up * 0.04) * u;
        // Khi đậu: cánh gập về sau, mép trước ở ngoài, lông phủ lên lưng.
        const folded = k === 0 ? 1.16 : k === 3 || k === 4 ? 0.17 : 0;
        const mix = THREE.MathUtils.lerp;
        bone.rotation.set(mix(twist, k === 0 ? 0.62 : 0, rest), side * mix(sweep, folded, rest), side * mix(lift, k === 0 ? -0.13 : -0.015, rest));
      });
      bones[0]!.scale.setScalar(1 - rest * 0.42);
    }
    head.rotation.set(look[1], look[0], look[2]);
    for (const { k, plume } of tail) {
      plume.rotation.set(flare * 0.45 - down * 0.05 + rest * 0.1, -k * (0.075 + flare * 0.11 + Math.abs(steer) * 0.03 - fold * 0.045 - rest * 0.045) + steer * 0.18, steer * 0.3);
    }
    for (const leg of legs) {
      leg.rotation.x = THREE.MathUtils.lerp(1.35 - flare * 1.75, -pitch, stand);
      leg.scale.setScalar(THREE.MathUtils.lerp(0.35 + flare * 0.75, reach, stand));
    }
  }
  return { bird, pose };
}

/** Dải mờ dần từ dưới lên, cho cột sáng lúc khép giáp. */
function beamTexture() {
  const canvas = document.createElement("canvas");
  canvas.width = 4;
  canvas.height = 128;
  const ctx = canvas.getContext("2d")!;
  const paint = ctx.createLinearGradient(0, 128, 0, 0);
  paint.addColorStop(0, "rgb(255 255 255 / .85)");
  paint.addColorStop(0.35, "rgb(255 255 255 / .22)");
  paint.addColorStop(1, "rgb(255 255 255 / 0)");
  ctx.fillStyle = paint;
  ctx.fillRect(0, 0, 4, 128);
  return new THREE.CanvasTexture(canvas);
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
  // Đèn chớp dùng chung cho lúc khép giáp và lúc va chạm. Luôn có mặt (độ sáng 0) để không phải biên dịch lại shader.
  const burst = new THREE.PointLight("#ffffff", 0, 12, 1.5);
  scene.add(sun, rim, inner, burst);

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
  const linerBody = new THREE.Mesh(new THREE.CylinderGeometry(1.12, 1.5, 3.3, PER_TIER), new THREE.MeshStandardMaterial({ color: "#0c0d10", roughness: 0.5, metalness: 0.6, emissive: "#ffffff", emissiveIntensity: 0 }));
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
  const paper = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, side: THREE.DoubleSide, flatShading: true, emissive: "#ffffff", emissiveIntensity: 0.14 });
  // Phần tự sáng ăn theo màu của đỉnh, để lông đỏ vẫn đỏ rực.
  paper.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>", "totalEmissiveRadiance *= vColor.rgb;");
  };
  const { bird, pose } = buildFalcon(paper);
  scene.add(bird);
  const birdIn = new Spring(0, 0, 22, 8);
  let dive = 9; // giây kể từ lúc lao xuống; lớn = đang lượn
  bird.rotation.order = "YXZ";
  let beat = 0;
  let power = 0.4;
  const fly = { at: PERCH.clone().add(new THREE.Vector3(0, 5, ORBIT.z)), climb: 0, speed: 1.4, yaw: Math.PI / 2, turn: 0 };
  const nose = new Spring(0, 0, 60, 13);
  const bank = new Spring(0, 0, 34, 10);
  const tuck = new Spring(0, 0, 220, 25);
  const brake = new Spring(0, 0, 70, 14);
  const look = [new Spring(0, 0, 45, 12), new Spring(0, 0, 45, 12), new Spring(0, 0, 45, 12)] as const;
  const rest = new Spring(0, 0, 38, 10.5);
  const stand = new Spring(0, 0, 60, 15);
  const crouch = new Spring(0, 0, 95, 11); // nhún chân: lúc chạm đất, lúc lấy đà, lúc giật mình
  let leave = 9; // giây kể từ lúc có lệnh mở khoá
  let landed = 0; // đã đậu được bao lâu; 0 = đang bay
  const glance = { wait: 0, yaw: 0, tilt: 0, watch: true };
  const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
  const aim = new THREE.Vector3();

  /** Bay thật: chỉ tiến theo hướng mũi, muốn đổi đường thì phải lái, nên không bao giờ trượt ngang hay lùi. */
  function flyBird(dt: number, signing: boolean) {
    const guarding = view.step >= 3 && view.step < 7;
    const striking = guarding && dive < DIVE + 0.35;
    const landing = guarding && !striking;
    const coiling = !guarding && landed > 0 && leave < 0.2; // chùn chân lấy đà
    const perched = landing || coiling;
    let height: number;
    if (striking) {
      // Bổ nhào tới đỉnh Guard, rồi hãm tại chỗ và quay mặt về phía khoá đã lộ.
      aim.copy(STRIKE).sub(fly.at).setY(0);
      const gap = aim.length();
      const arriving = dive < DIVE && gap > 0.3;
      const heading = arriving ? Math.atan2(aim.x, aim.z) : 1.05;
      fly.turn += (wrap(heading - fly.yaw) * (arriving ? 16 : 5) - fly.turn) * Math.min(1, dt * 18);
      // Còn quay mặt thì chưa tăng tốc, để lao đi bằng mũi chứ không bằng sườn.
      const facing = Math.max(0, Math.cos(wrap(heading - fly.yaw)));
      const pace = arriving ? Math.max(1.1, Math.min(11, (gap / Math.max(0.07, DIVE - dive)) * 1.35) * facing * facing) : gap * 3;
      fly.speed += (pace - fly.speed) * Math.min(1, dt * 22);
      const travel = Math.min(gap, fly.speed * dt);
      if (arriving) {
        // Đầu cú lao đi theo mũi; càng gần đích càng ngắm thẳng vào đích.
        const lock = THREE.MathUtils.smoothstep(dive, 0.22, 0.45);
        aim.divideScalar(gap).multiplyScalar(lock);
        aim.x += Math.sin(fly.yaw) * (1 - lock);
        aim.z += Math.cos(fly.yaw) * (1 - lock);
        fly.at.addScaledVector(aim.normalize(), travel);
      } else if (gap > 0.001) fly.at.addScaledVector(aim.divideScalar(gap), travel);
      height = STRIKE.y;
    } else if (perched) {
      // Hạ xuống đỉnh Guard rồi đứng gác, quay mặt về phía khoá đã lộ.
      fly.turn += (wrap(1.05 - fly.yaw) * 4 - fly.turn) * Math.min(1, dt * 10);
      fly.speed += (0 - fly.speed) * Math.min(1, dt * 8);
      fly.at.x += (STRIKE.x - fly.at.x) * Math.min(1, dt * 6);
      fly.at.z += (STRIKE.z - fly.at.z) * Math.min(1, dt * 6);
      height = ROOF + LEG * 1.16 + 0.14 * Math.cos(nose.value) + 0.02 * Math.sin(nose.value);
    } else {
      // Lượn vòng: nhắm vào điểm phía trước trên vòng bay và lái dần về đó.
      // Lúc đang đếm giờ thì dịch vòng bay sang trái, để không bay sau lưng đồng hồ.
      const middle = PERCH.x - (view.step === 2 || view.step === 3 ? 0.5 : 0);
      const a = Math.atan2((fly.at.x - middle) / ORBIT.x, (fly.at.z - PERCH.z) / ORBIT.z) + 0.8;
      const heading = Math.atan2(middle + Math.sin(a) * ORBIT.x - fly.at.x, PERCH.z + Math.cos(a) * ORBIT.z - fly.at.z);
      // Vừa rời chỗ đậu thì bay thẳng lên trước đã, rồi mới lái.
      const rate = THREE.MathUtils.clamp(wrap(heading - fly.yaw) * 2.4, -1.7, 1.7) * THREE.MathUtils.smoothstep(leave, 0.4, 1.1);
      fly.turn += (rate - fly.turn) * Math.min(1, dt * 5);
      fly.speed += (1.3 + power * 0.45 - fly.speed) * Math.min(1, dt * 1.8);
      fly.at.x += Math.sin(fly.yaw) * fly.speed * dt;
      fly.at.z += Math.cos(fly.yaw) * fly.speed * dt;
      // Vòng bay hơi nghiêng về phía người xem, để lúc bay phía trước không che đỉnh Guard.
      height = PERCH.y + ((fly.at.z - PERCH.z) / ORBIT.z) * 0.2 + Math.sin(clock * 0.47) * 0.1;
    }
    fly.yaw = wrap(fly.yaw + fly.turn * dt);
    if (landed > 0 && !perched) {
      // Bật khỏi đỉnh Guard.
      landed = 0;
      fly.climb = 2.1;
      crouch.target = 0;
      beat = 0;
    }
    const stiff = striking ? 110 : landed > 0 ? 260 : landing ? 26 : 7;
    fly.climb += ((height + (1 - birdIn.value) * 5 - fly.at.y) * stiff - fly.climb * 2 * Math.sqrt(stiff)) * dt;
    fly.at.y += fly.climb * dt;

    if (perched && landed === 0 && Math.abs(fly.at.y - height) < 0.035) {
      landed = 0.001;
      crouch.velocity = 1.5;
      glance.wait = 1.1;
      glance.watch = true;
    } else if (landed > 0) landed += dt;
    if (coiling) crouch.target = 0.75;
    const startled = guarding && hitAge < 0.35;
    if (startled && landed > 0) crouch.target = 0.35;
    else if (!coiling) crouch.target = 0;
    rest.target = landed > 0.12 && !coiling ? (startled ? 0.55 : signing ? 0.84 : 1) : 0;
    stand.target = perched ? 1 : 0;
    tuck.target = guarding && dive > 0.06 && dive < DIVE - 0.12 ? 1 : 0;
    brake.target = guarding && dive > DIVE - 0.12 && landed < 0.1 ? 1 : 0;
    nose.target = perched ? (landed > 0 ? -0.4 : -0.5) + (coiling ? 0.3 : 0) : 0.12 + tuck.target * 0.7 - brake.target * 0.5 - (striking ? 0 : THREE.MathUtils.clamp(fly.climb * 0.35, -0.35, 0.35));
    bank.target = THREE.MathUtils.clamp(-fly.turn * 0.5, -0.65, 0.65) + (perched ? Math.sin(clock * 0.6) * 0.02 : Math.sin(clock * 1.7) * 0.03 + Math.sin(clock * 2.9 + 1) * 0.02);
    for (const s of [nose, bank, tuck, brake, rest, stand, crouch, ...look]) s.step(dt);

    // Vỗ vài nhịp rồi lượn, như chim săn mồi thật; bay lên, hãm lại hay đang ký thì vỗ liên tục.
    const bout = THREE.MathUtils.smoothstep(Math.sin(clock * 0.95) + Math.sin(clock * 0.37 + 2) * 0.5, 0.1, 0.8);
    const effort = landed > 0 ? 0 : Math.max(bout * 0.62, landing ? 0.8 : 0, leave < 1.3 ? 1 : 0, signing ? 0.8 : 0, brake.target, THREE.MathUtils.clamp(fly.climb * 0.7, 0, 0.9), !striking && fly.speed < 1 ? 0.85 : 0) * (1 - tuck.value);
    power += (effort - power) * Math.min(1, dt * 4.5);
    if (landed === 0 || power > 0.05) beat += dt * (4.2 + power * 6.5 + (leave < 0.9 ? 3 : 0));

    bird.position.copy(fly.at);
    bird.position.y -= Math.cos(beat + 0.4) * power * 0.09 * (landed > 0 ? 0 : 1); // cánh đập xuống thì thân nhấc lên
    if (landed > 0) bird.position.y += Math.sin(clock * 2.1) * 0.008 - Math.max(-0.2, crouch.value) * 0.24; // thở và nhún
    const pitch = nose.value + Math.sin(beat) * power * 0.05;
    bird.rotation.set(pitch, fly.yaw, bank.value);
    // Chân dài vừa đủ để vuốt chạm mặt Guard, nên thân nhún mà chân không trượt.
    const reach = THREE.MathUtils.clamp((bird.position.y - 0.14 * Math.cos(pitch) - 0.02 * Math.sin(pitch) - ROOF) / LEG, 0.45, 1.25);
    bird.scale.setScalar(1);

    // Đầu nhìn về mũi dao hoặc khoá đã lộ nếu nó ở phía trước, không thì đảo mắt nhìn quanh.
    const threat = view.step >= 2 && view.step < 7;
    const to = blade.visible ? blade.position : key.position;
    const side = wrap(Math.atan2(to.x - fly.at.x, to.z - fly.at.z) - fly.yaw);
    const watching = threat && Math.abs(side) < 1.9;
    if (landed > 0) {
      // Chim đứng gác đảo đầu từng nhịp dứt khoát rồi giữ yên, chứ không lắc đều.
      glance.wait -= dt;
      if (glance.wait <= 0) {
        glance.watch = !glance.watch;
        glance.wait = glance.watch ? 1.4 + Math.random() * 1.8 : 0.7 + Math.random() * 0.9;
        glance.yaw = (Math.random() < 0.5 ? -1 : 1) * (0.5 + Math.random() * 0.6);
        glance.tilt = (Math.random() - 0.5) * 0.45;
      }
      const alert = startled || view.step === 3;
      look[0].target = alert || glance.watch ? THREE.MathUtils.clamp(side, -1.1, 1.1) : glance.yaw;
      look[1].target = (alert || glance.watch ? 0.32 : 0.02) - nose.value * 0.8;
      look[2].target = alert ? 0 : glance.tilt;
    } else {
      look[0].target = watching ? THREE.MathUtils.clamp(side, -0.85, 0.85) : Math.sin(clock * 0.8) * 0.3 + Math.sin(clock * 0.31) * 0.25;
      look[1].target = (watching ? 0.3 : 0.08) - nose.value * 0.6;
      look[2].target = 0;
    }
    pose(beat, power, tuck.value, brake.value, THREE.MathUtils.clamp(-bank.value * 1.4, -1, 1), [look[0].value, look[1].value, look[2].value - bank.value * 0.8], THREE.MathUtils.clamp(rest.value, 0, 1.05), stand.value, reach, pitch);
  }
  const wave = new THREE.Mesh(
    new THREE.RingGeometry(0.93, 1, 72),
    new THREE.MeshBasicMaterial({ color: "#ffffff", transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false }),
  );
  wave.rotation.x = -Math.PI / 2;
  wave.position.y = 0.06;
  scene.add(wave);
  let waveAge = 9;

  // Loé sáng khi giáp khép: ánh sáng lọt qua khe, chạy từ chân lên đỉnh rồi thoát ra thành cột.
  let sealAge = 9;
  let sealed = false;
  const beamMap = beamTexture();
  const beam = new THREE.Mesh(
    new THREE.CylinderGeometry(1.05, 0.72, 4.6, 6, 1, true),
    new THREE.MeshBasicMaterial({ map: beamMap, transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending, fog: false }),
  );
  beam.position.y = 3.4 + 2.3;
  const sealHalo = halo("#ffffff", 9);
  sealHalo.position.set(0, 3.6, -1.6);
  scene.add(beam, sealHalo);

  // Loé sáng và vòng chấn động tại điểm va chạm.
  let hitAge = 9;
  let hitPower = 0;
  const flare = halo("#ff5a70", 1);
  const ripple = new THREE.Mesh(
    new THREE.RingGeometry(0.82, 1, 6),
    new THREE.MeshBasicMaterial({ color: "#ff8a9a", transparent: true, opacity: 0, side: THREE.DoubleSide, depthWrite: false, blending: THREE.AdditiveBlending }),
  );
  scene.add(flare, ripple);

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
  /** Máy quay lia gần: 0 = toàn cảnh, 1 = sát điểm va chạm. */
  const close = new Spring(0, 0, 30, 10.5);
  const closeOn = new THREE.Vector3();
  let closeFor = 0;
  let slowFor = 0; // giây quay chậm còn lại, ngay sau cú va
  let shake = 0;
  let clock = 0;
  let size = { w: 1, h: 1, left: 0, top: 0 };
  /** 0 = đẹp nhất. Mỗi mức giảm số điểm ảnh; mức cuối bỏ luôn bóng đổ và hai đèn phụ. */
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
    shake = 0.13 * power;
    hitAge = 0;
    hitPower = power;
    slowFor = 0.5 * power;
    flare.position.copy(at).addScaledVector(out, 0.12);
    ripple.position.copy(flare.position);
    ripple.lookAt(at.clone().addScaledVector(out, 5));
  }

  function set(next: DrillView) {
    const before = view.step;
    Object.assign(view, next);
    const s = view.step;
    if (s < before) {
      strikes = [];
      closeFor = 0;
    }
    built.target = s >= 1 ? 1 : 0;
    if (s === 0 || (before === 0 && s > 0)) builtClock = 0;
    const locked = s >= 3 && s < 7;
    if (locked && shut.target === 0) {
      dive = 0; // chim ưng lao xuống, chạm tới nơi thì giáp mới khép
    } else if (!locked && shut.target === 1) {
      // Mở khoá: chim cất cánh trước, giáp mới mở dưới chân nó. Diễn tập lại từ đầu thì mở luôn.
      if (s < 3) {
        shut.target = 0;
        landed = 0;
      } else if (before < 7) leave = 0;
    }
    leaked.target = s >= 2 ? 1 : 0;
    fresh.target = s >= 7 ? 1 : 0;
    birdIn.target = s >= 1 ? 1 : 0;
    bladeSize.target = s === 2 || s === 3 ? 1 : 0;
    bladeAt.target = 1 - view.timeLeft;
    breach.target = view.breached ? 1 : 0;
    if (s === 4 && before === 3 && !view.breached) {
      // Chờ máy quay vào gần rồi mũi dao mới lao.
      strikes.push({ t: -0.6, from: blade.position.clone(), hit: surface(KEY), own: true });
      closeOn.copy(strikes[0]!.hit).setY(CORE.y + 0.75); // đủ cao để thấy cả con chim đang gác
      closeFor = 1.75;
      bladeSize.value = 0;
      bladeSize.velocity = 0;
    }
    if (s === 8 && before === 7 && !view.breached) {
      // Khoá cũ thử hai đường: đề xuất mới và thực thi đề xuất cũ.
      for (const [delay, lift] of [[0.5, 0.7], [1.45, -0.35]] as const) {
        const hit = surface(KEY);
        hit.y += lift;
        strikes.push({ t: -delay, from: key.position.clone(), hit, own: false });
      }
      closeOn.copy(surface(KEY));
      closeFor = 2.6;
    }
    yaw.target = [0.34, 0.16, 0.3, -0.12, 0.2, -0.05, 0.05, 0.3, 0.1][s] ?? 0.1;
    zoom.target = [0.95, 1, 1, 0.98, 0.98, 0.97, 1, 1.03, 1.03][s] ?? 1;
  }

  function step(real: number) {
    // Máy quay theo giờ thật; mọi thứ khác chậm lại một nhịp sau cú va.
    const dt = slowFor > 0 ? real * 0.22 : real;
    slowFor = Math.max(0, slowFor - real);
    closeFor = Math.max(0, closeFor - real);
    close.target = closeFor > 0 ? (view.step === 8 ? 0.6 : 1) : 0; // bước 8 có khoá mới đứng trước, nên lùi hơn
    close.step(real);
    clock += dt;
    builtClock += dt;
    for (const s of [built, shut, leaked, fresh, bladeSize, bladeAt, birdIn, yaw, zoom, breach]) s.step(dt);
    shake = Math.max(0, shake - real * 0.5);

    // Loé sáng. Mỗi lần chỉ loé một nhịp rồi tắt dần, không nhấp nháy.
    if (!sealed && shut.target === 1 && shut.value > 0.86) {
      sealed = true;
      sealAge = 0;
    } else if (shut.target === 0) sealed = false;
    sealAge += dt;
    hitAge += dt;
    const seal = sealAge < 3 ? Math.min(1, sealAge / 0.06) * Math.exp(-sealAge * 2.1) : 0;
    const hit = hitAge < 2 ? Math.exp(-hitAge * 9) * hitPower : 0;
    linerBody.material.emissiveIntensity = seal * 3.2;
    crown.material.color.set("#ff2d4b").lerp(WHITE, seal * 0.8);
    beam.material.opacity = seal * 0.6;
    beam.visible = seal > 0.01;
    beam.scale.set(1 + sealAge * 0.25, 0.55 + Math.min(1, sealAge * 3) * 0.45, 1 + sealAge * 0.25);
    beam.position.y = 3.4 + 2.3 * beam.scale.y;
    (sealHalo.material as THREE.SpriteMaterial).opacity = seal * 0.3;
    sealHalo.visible = seal > 0.01;
    if (hit > seal * 0.5) {
      burst.position.copy(flare.position).addScaledVector(closeOn.clone().sub(CORE).setY(0).normalize(), 0.7);
      burst.color.set("#ff2745");
      burst.intensity = hit * 20;
    } else {
      burst.position.set(1.6, 4.4, 3);
      burst.color.copy(WHITE);
      burst.intensity = seal * 14;
    }
    flare.scale.setScalar(1.2 + hit * 3.6);
    (flare.material as THREE.SpriteMaterial).opacity = Math.min(1, hit * 1.3);
    flare.visible = hit > 0.01;
    ripple.scale.setScalar(0.25 + (1 - Math.exp(-hitAge * 5)) * 1.7);
    ripple.material.opacity = Math.max(0, 0.9 - hitAge * 1.7) * hitPower;
    ripple.visible = hitAge < 0.55;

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
      // Vệt sáng quét từ chân lên đỉnh ngay sau khi khép.
      const band = sealAge < 1.2 ? Math.exp(-Math.pow(p.tier - (sealAge * 7 - 0.8), 2) * 1.4) * 1.3 : 0;
      armour.setColorAt(i, color.copy(WHITE).multiplyScalar(0.72 + shut.value * 0.28 - seal * 0.5 + band).lerp(RED, Math.min(1, p.heat + breach.value * 0.8)));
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
    keyHalo.visible = leaked.value > 0.01;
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
      if (s.t < 0) {
        if (s.own) {
          // Mũi dao của đề xuất đang chờ: vẫn thấy nó trong lúc máy quay vào gần.
          dart.visible = true;
          dart.position.copy(s.from);
          dart.lookAt(s.hit);
          dart.scale.setScalar(1);
        }
        continue;
      }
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
    if (locked && shut.target === 0 && dive > DIVE) {
      shut.target = 1;
      waveAge = 0;
      shake = 0.1;
    }
    leave += dt;
    if (!locked && shut.target === 1 && leave > 0.42) shut.target = 0;
    const signing = view.busy && (view.step === 2 || view.step === 5);
    flyBird(dt, signing);
    paper.emissiveIntensity = 0.14 + (signing ? 0.35 + 0.25 * Math.sin(clock * 12) : 0);

    waveAge += dt;
    wave.scale.setScalar(1.6 + waveAge * 7.5);
    (wave.material as THREE.MeshBasicMaterial).opacity = Math.max(0, 0.75 - waveAge * 0.85);
    wave.visible = waveAge < 1;

    // Không có mảnh nào đang bay thì khỏi tính và khỏi vẽ.
    debris.visible = shards.some((s) => s.life > 0);
    if (debris.visible) shards.forEach((s, i) => {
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
    if (debris.visible) debris.instanceMatrix.needsUpdate = true;
  }

  function place() {
    // Vùng nhìn thấy là phần canvas không bị khung chữ che; camera lùi đủ xa để cảnh lọt vào vùng đó.
    const w = Math.max(1, size.w - size.left);
    const h = Math.max(1, size.h - size.top);
    const half = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2)) * (h / size.h);
    const distance = Math.max(3.25 / half, 4.75 / (half * (w / h))) * zoom.value * (1 - close.value * 0.36);
    const a = yaw.value + drag.yaw + close.value * 0.16;
    const pitch = THREE.MathUtils.clamp(0.24 + drag.pitch - close.value * 0.1, 0.06, 0.9);
    const focus = new THREE.Vector3(1.45, 2.45, 0).lerp(closeOn, close.value * 0.85);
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
    // Khi máy quay vào gần, vật ra khỏi khung thì nhãn cũng ẩn, không dồn vào mép.
    const px = ((spot.x + 1) / 2) * size.w, py = ((1 - spot.y) / 2) * size.h;
    const inside = close.value < 0.15 || (px > size.left + 50 && px < size.w - 50 && py > 14 && py < size.h - 16);
    return { x: THREE.MathUtils.clamp(((spot.x + 1) / 2) * size.w, size.left + 60, size.w - 60), y: THREE.MathUtils.clamp(((1 - spot.y) / 2) * size.h, 18, size.h - 20), show: show && inside };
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
    async prepare() {
      await renderer.compileAsync(scene, camera);
      // Vẽ thử một khung với mọi vật cùng hiện, để dữ liệu và trạng thái card đồ hoạ cũng sẵn sàng trước.
      const hidden: THREE.Object3D[] = [];
      scene.traverse((o) => {
        if (!o.visible) hidden.push(o);
        o.visible = true;
      });
      renderer.render(scene, camera);
      for (const o of hidden) o.visible = false;
    },
    /** Hạ một mức chất lượng. Trả về false nếu đã ở mức thấp nhất. */
    lower() {
      if (quality === 3) return false;
      const before = pixelRatio();
      do quality++;
      while (quality < 3 && pixelRatio() === before);
      if (quality === 3) {
        // Đổi số đèn và bóng đổ cùng một lúc, vì cả hai đều bắt biên dịch lại shader. Loé sáng vẫn còn nhờ các quầng sáng.
        sun.castShadow = burst.visible = rim.visible = false;
      }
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
        (o as THREE.SkinnedMesh).skeleton?.dispose();
        for (const m of [mesh.material].flat()) m?.dispose();
      });
      glow.dispose();
      beamMap.dispose();
      room.dispose();
      scene.environment?.dispose();
      renderer.dispose();
    },
  };
}
export type DrillScene = ReturnType<typeof createDrillScene>;
