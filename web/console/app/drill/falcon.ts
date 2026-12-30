import * as THREE from "three";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";

/**
 * Chim cắt lớn (loài của chữ ký Falcon), mũi hướng về +z: thân liền khối, cánh gồm nhiều lớp lông cong xếp lên nhau.
 * Màu lông vẽ sẵn trên một ảnh: nửa trái trải quanh thân, nửa phải là bốn kiểu lông. Cánh có chuỗi xương dọc sải nên uốn liền.
 */
const TAIL_END = -0.8, FACE = 1.0; // hai đầu của phần thân được vẽ trên ảnh
const PRIMARY = 0, SECONDARY = 1, COVERT = 2, RECTRIX = 3;

/** Số ngẫu nhiên cố định, để lần nào mở trang con chim cũng y hệt. */
function dice(seed: number) {
  return () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
}

function plumage() {
  const canvas = document.createElement("canvas");
  canvas.width = 2048;
  canvas.height = 1024;
  const ctx = canvas.getContext("2d")!;
  const rnd = dice(7);
  ctx.fillStyle = "#efedf0";
  ctx.fillRect(0, 0, 2048, 1024);

  // Thân. Ngang: vòng quanh thân, bắt đầu từ bụng. Dọc: từ đầu (trên) về đuôi (dưới).
  const y = (z: number) => ((FACE - z) / (FACE - TAIL_END)) * 1024;
  const x = (fromTop: number, side: number) => 512 + (side * fromTop * 512) / Math.PI;
  const hood = (z: number) => (z < 0.4 ? 0 : z < 0.52 ? 0.5 + ((z - 0.4) / 0.12) * 0.72 : z < 0.8 ? 1.24 : 1.24 - (z - 0.8) * 0.5);
  ctx.save();
  ctx.beginPath();
  ctx.rect(0, 0, 1024, 1024);
  ctx.clip();
  // Lông nhỏ phủ từ đuôi lên đầu, chiếc trước đè chiếc sau.
  for (let py = 1040; py > -20; py -= 0) {
    const z = FACE - (py / 1024) * (FACE - TAIL_END);
    const small = THREE.MathUtils.smoothstep(z, 0.3, 0.65);
    const w = 30 - small * 15, h = 84 - small * 50;
    const shift = rnd() * w;
    for (let px = -w + shift; px < 1024 + w; px += w * 0.62) {
      const jx = px + (rnd() - 0.5) * w * 0.4, jy = py + (rnd() - 0.5) * h * 0.4;
      const a = Math.abs(((jx - 512) / 512) * Math.PI);
      const red = z > 0.4 && a < hood(z) + (rnd() - 0.5) * 0.1;
      const shade = rnd();
      ctx.fillStyle = red ? `hsl(${351 + shade * 3} ${80 + shade * 8}% ${42 + shade * 6}%)` : `hsl(${280 + shade * 40} 6% ${93 + shade * 4}%)`;
      ctx.shadowColor = red ? "rgb(70 0 12 / .3)" : "rgb(70 62 84 / .1)";
      ctx.shadowBlur = 5;
      ctx.shadowOffsetY = 2;
      ctx.beginPath();
      ctx.moveTo(jx - w / 2, jy - h * 0.4);
      ctx.quadraticCurveTo(jx - w * 0.5, jy + h * 0.25, jx, jy + h * 0.6);
      ctx.quadraticCurveTo(jx + w * 0.5, jy + h * 0.25, jx + w / 2, jy - h * 0.4);
      ctx.fill();
    }
    py -= h * 0.3;
  }
  ctx.shadowColor = "transparent";
  for (const side of [-1, 1]) {
    // Vệt sẫm dưới mắt, mép tua theo lông.
    ctx.fillStyle = "#17171b";
    ctx.beginPath();
    ctx.moveTo(x(1.2, side), y(0.79));
    ctx.lineTo(x(1.2, side), y(0.635));
    for (let k = 0; k <= 7; k++) ctx.lineTo(x(1.28 + k * 0.125, side), y(0.64 + k * 0.01 + (k % 2) * 0.013));
    ctx.lineTo(x(2.2, side), y(0.715));
    for (let k = 7; k >= 0; k--) ctx.lineTo(x(1.28 + k * 0.12, side), y(0.775 - k * 0.007 - (k % 2) * 0.012));
    ctx.fill();
    // Hốc mắt.
    const eye = ctx.createRadialGradient(x(1.3, side), y(0.845), 4, x(1.3, side), y(0.845), 46);
    eye.addColorStop(0, "rgb(30 4 10 / .85)");
    eye.addColorStop(0.42, "rgb(50 6 14 / .5)");
    eye.addColorStop(1, "rgb(50 6 14 / 0)");
    ctx.fillStyle = eye;
    ctx.fillRect(0, 0, 1024, 1024);
  }
  ctx.restore();

  // Bốn kiểu lông. Trên: gốc, dưới: ngọn. `red`: phần từ đâu trở xuống là đỏ.
  [0.42, 0.72, 2, 0.6].forEach((red, tile) => {
    const left = 1024 + tile * 256;
    ctx.save();
    ctx.beginPath();
    ctx.rect(left, 0, 256, 1024);
    ctx.clip();
    const white = ctx.createLinearGradient(0, 0, 0, 1024);
    white.addColorStop(0, tile === COVERT ? "#f1eff3" : "#cfccd5");
    white.addColorStop(0.45, "#e8e6eb");
    white.addColorStop(1, "#f7f6f8");
    ctx.fillStyle = white;
    ctx.fillRect(left, 0, 256, 1024);
    if (red < 1) {
      const paint = ctx.createLinearGradient(0, red * 1024, 0, 1024);
      paint.addColorStop(0, "#d3142f");
      paint.addColorStop(1, "#a30d23");
      ctx.fillStyle = paint;
      ctx.beginPath();
      ctx.moveTo(left, 1024);
      for (let k = 0; k <= 16; k++) ctx.lineTo(left + k * 16, red * 1024 - 40 + k * 5 + (k % 2) * 12 + rnd() * 8);
      ctx.lineTo(left + 256, 1024);
      ctx.fill();
    }
    // Tơ lông toả từ sống lông.
    ctx.lineWidth = 1.5;
    for (let k = 0; k < 240; k++) {
      const py = k * 5 - 90, dark = rnd() > 0.5;
      ctx.strokeStyle = dark ? `rgb(40 20 40 / ${0.03 + rnd() * 0.07})` : `rgb(255 255 255 / ${0.03 + rnd() * 0.09})`;
      ctx.beginPath();
      ctx.moveTo(left, py + 70);
      ctx.lineTo(left + 90, py);
      ctx.lineTo(left + 256, py + 130);
      ctx.stroke();
    }
    ctx.fillStyle = "rgb(60 40 60 / .2)";
    ctx.fillRect(left + 88, 0, 4, 1024);
    ctx.fillStyle = "rgb(255 255 255 / .3)";
    ctx.fillRect(left + 92, 0, 3, 1024);
    // Mép sau tối dần vì bị chiếc bên cạnh che.
    const side = ctx.createLinearGradient(left, 0, left + 256, 0);
    side.addColorStop(0, "rgb(255 255 255 / .22)");
    side.addColorStop(0.2, "rgb(255 255 255 / 0)");
    side.addColorStop(0.62, "rgb(38 26 48 / 0)");
    side.addColorStop(1, tile === COVERT ? "rgb(38 26 48 / .1)" : "rgb(38 26 48 / .26)");
    ctx.fillStyle = side;
    ctx.fillRect(left, 0, 256, 1024);
    ctx.restore();
  });
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;
  return map;
}

type Vertex = { at: [number, number, number]; uv: [number, number]; station?: number };

/** Mặt lưới mịn. `closed`: khép vòng theo cột. `soft`: kéo pháp tuyến về hướng lên, để lớp lông bắt sáng êm như một mặt. */
function sheet(rows: number, cols: number, vertex: (row: number, col: number) => Vertex, { closed = false, soft = 0 } = {}) {
  const at: number[] = [], uv: number[] = [], station: number[] = [], index: number[] = [];
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const v = vertex(r / rows, c / cols);
      at.push(...v.at);
      uv.push(...v.uv);
      station.push(v.station ?? 0);
      if (r < rows && c < cols) {
        const a = r * (cols + 1) + c, b = a + cols + 1;
        index.push(a, b, a + 1, a + 1, b, b + 1);
      }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute("position", new THREE.Float32BufferAttribute(at, 3));
  g.setAttribute("uv", new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(index);
  g.computeVertexNormals();
  const n = g.getAttribute("normal") as THREE.BufferAttribute;
  // Mặt ngoài phải quay ra ngoài (khối kín) hoặc lên trên (lông); hai cánh đối xứng nên có một bên bị ngược.
  let facing = 0;
  for (let k = 0; k < n.count; k++) {
    const row = Math.floor(k / (cols + 1)) * (cols + 1);
    const half = row + ((k - row + (cols >> 1)) % cols);
    facing += closed ? [0, 1, 2].reduce((s, d) => s + n.getComponent(k, d) * (at[k * 3 + d]! - at[half * 3 + d]!), 0) : n.getY(k);
  }
  if (facing < 0) {
    for (let k = 0; k < index.length; k += 3) [index[k], index[k + 1]] = [index[k + 1]!, index[k]!];
    g.setIndex(index);
    for (let k = 0; k < n.array.length; k++) n.array[k] = -n.array[k]!;
  }
  const v = new THREE.Vector3(), w = new THREE.Vector3();
  for (let r = 0; closed && r <= rows; r++) {
    const a = r * (cols + 1), b = a + cols;
    v.fromBufferAttribute(n, a).add(w.fromBufferAttribute(n, b)).normalize();
    n.setXYZ(a, v.x, v.y, v.z);
    n.setXYZ(b, v.x, v.y, v.z);
  }
  for (let k = 0; soft && k < n.count; k++) {
    v.fromBufferAttribute(n, k).lerp(w.set(0, 1, 0), soft).normalize();
    n.setXYZ(k, v.x, v.y, v.z);
  }
  g.setAttribute("station", new THREE.Float32BufferAttribute(station, 1));
  return g;
}

type Ring = [z: number, rx: number, ry: number, y: number];

/** Khối tròn mượt đi qua các lát cắt. */
function loft(rings: Ring[], rows: number, cols: number, uv: (u: number, z: number) => [number, number]) {
  const main = new THREE.CatmullRomCurve3(rings.map(([z, , , y]) => new THREE.Vector3(0, y, z)), false, "centripetal");
  const radii = new THREE.CatmullRomCurve3(rings.map(([, rx, ry]) => new THREE.Vector3(rx, ry, 0)), false, "centripetal");
  return sheet(rows, cols, (r, c) => {
    const p = main.getPoint(r), q = radii.getPoint(r), a = c * Math.PI * 2 - Math.PI / 2;
    return { at: [Math.cos(a) * Math.max(0.0005, q.x), p.y + Math.sin(a) * Math.max(0.0005, q.y), p.z], uv: uv(c, p.z) };
  }, { closed: true });
}

type Feather = { root: [number, number, number]; turn: number; length: number; width: number; tile: number; curve?: number; droop?: number; tilt?: number; point?: number };

/** Một chiếc lông cong, nhọn dần về ngọn, chĩa theo góc `turn` (0 = ra ngoài, 90° = về phía đuôi). */
function feather({ root, turn, length, width, tile, curve = 0.12, droop = 0.03, tilt = 0.05, point = 2.4 }: Feather, side: number) {
  const spine: [number, number][] = [[0, 0]];
  const ROWS = 12;
  for (let k = 0; k < ROWS; k++) {
    const a = turn + curve * (k / ROWS);
    const [px, pz] = spine[k]!;
    spine.push([px + (Math.cos(a) * length) / ROWS, pz - (Math.sin(a) * length) / ROWS]);
  }
  return sheet(ROWS, 4, (r, c) => {
    const [px, pz] = spine[Math.round(r * ROWS)]!;
    const a = turn + curve * r, s = c * 2 - 1;
    const wide = width * Math.min(1, 0.45 + r * 3) * (1 - Math.pow(r, point));
    const across = (s < 0 ? s * 0.38 : s * 0.62) * wide; // vành trước hẹp hơn vành sau
    const x = root[0] + px - Math.sin(a) * across, z = root[2] + pz - Math.cos(a) * across;
    const lift = -droop * r * r - s * tilt * wide - s * s * wide * 0.09;
    return {
      at: [side * x, root[1] + lift, z],
      uv: [(1024 + tile * 256 + 8 + c * 240) / 2048, 1 - (0.008 + r * 0.984)],
      station: root[0] + (x - root[0]) * 0.3, // ngọn lông trễ hơn gốc một chút
    };
  }, { soft: 0.55 });
}

export function buildFalcon() {
  const bird = new THREE.Group();
  const map = plumage();
  const material = new THREE.MeshStandardMaterial({ map, roughness: 0.78, side: THREE.DoubleSide, emissive: "#ffffff", emissiveIntensity: 0.08 });
  // Phần tự sáng ăn theo màu lông, để lông đỏ vẫn đỏ rực.
  material.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace("#include <emissivemap_fragment>", "totalEmissiveRadiance *= diffuseColor.rgb;");
  };
  const horn = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.24, metalness: 0.05 });
  const solid = (mesh: THREE.Mesh) => {
    mesh.castShadow = mesh.receiveShadow = true;
    return mesh;
  };
  /** Gắn lưới vào chuỗi xương: mỗi điểm chia trọng số cho hai xương kề vị trí của nó. */
  const skin = (g: THREE.BufferGeometry, bones: THREE.Bone[], place: (n: number) => number) => {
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
    solid(mesh);
    mesh.frustumCulled = false;
    mesh.add(bones[0]!);
    bird.add(mesh);
    mesh.updateMatrixWorld(true);
    mesh.bind(new THREE.Skeleton(bones));
    return mesh;
  };
  const white: [number, number] = [(1024 + COVERT * 256 + 50) / 2048, 0.3];

  const STEP = 0.25; // khoảng cách hai xương dọc sải cánh
  const wrist = 0.84;
  /** Mép trước của cánh: nhô ra ở cổ tay rồi thu về ngọn, thành hình lưỡi liềm. */
  const lead = (x: number) => -0.13 * Math.exp(-(x + 0.16) * 8) + (x < wrist ? 0.13 + 0.13 * THREE.MathUtils.smoothstep(x, 0.15, wrist) : 0.26 - 0.2 * Math.pow((x - wrist) / 0.75, 1.5));
  const wings = [-1, 1].map((side) => {
    const parts: THREE.BufferGeometry[] = [];
    /** Kèm dáng gập: bàn cánh rút ngắn, mọi chiếc lông khép về dọc sải cánh, chiếc này nằm dưới chiếc kia. */
    const tucked = (x: number) => (x < wrist ? x : wrist + (x - wrist) * 0.3);
    const foldable = (f: Feather) => {
      const g = feather(f, side);
      const [x, y, z] = f.root;
      const shut = feather({ ...f, root: [tucked(x), y * 1.3, 0.12 + (z - lead(x)) * 0.7], turn: 0.1 + f.turn * 0.2, curve: 0.04, length: f.length * (f.tile === PRIMARY ? 0.92 : 1) }, side);
      g.morphAttributes.position = [shut.getAttribute("position")];
      return g;
    };
    const row = (count: number, make: (t: number) => Feather) => {
      for (let k = 0; k < count; k++) parts.push(foldable(make(k / (count - 1))));
    };
    // Lông bay sơ cấp dài nhọn, xoè như ngón tay; rồi lông thứ cấp dọc cẳng cánh.
    row(8, (t) => {
      const x = 0.8 + t * 0.7;
      return { root: [x, -0.012 - t * 0.012, lead(x) - 0.07], turn: 1.32 - t * 1.08, length: 0.78 + t * 0.6 - Math.pow(t, 6) * 0.05, width: 0.27 - t * 0.08, tile: PRIMARY, curve: 0.2, droop: 0.05, tilt: 0.09, point: 1.8 };
    });
    row(11, (t) => ({ root: [0.02 + t * 0.8, -0.012, lead(t * 0.8) - 0.1], turn: 1.66 - t * 0.28, length: 0.62 + t * 0.1, width: 0.2, tile: SECONDARY, curve: 0.1, droop: 0.05, point: 5 }));
    // Lông phủ: hai lớp trên, một lớp dưới.
    row(17, (t) => {
      const x = 0.03 + t * 1.38;
      return { root: [x, 0.018, lead(x) - 0.05], turn: 1.62 - t * 0.9 - Math.pow(t, 4) * 0.2, length: 0.42 - t * 0.04, width: 0.2 - t * 0.09, tile: COVERT, droop: 0.02, tilt: 0.03, point: 2.6 };
    });
    row(15, (t) => {
      const x = 0.02 + t * 1.36;
      return { root: [x, 0.036, lead(x) - 0.015], turn: 1.6 - t * 0.85 - Math.pow(t, 4) * 0.2, length: 0.27 - t * 0.04, width: 0.18 - t * 0.12, tile: COVERT, droop: 0.03, tilt: 0.02, point: 2.4 };
    });
    row(16, (t) => {
      const x = 0.03 + t * 1.36;
      return { root: [x, -0.036, lead(x) - 0.03], turn: 1.6 - t * 0.88 - Math.pow(t, 4) * 0.2, length: 0.36 - t * 0.05, width: 0.19 - t * 0.11, tile: COVERT, droop: -0.014, tilt: -0.02, point: 2.4 };
    });
    // Xương cánh bọc lông mịn, dày ở vai, thon về ngọn.
    const arm = (shut: boolean) => sheet(22, 12, (r, c) => {
      const x = -0.16 + r * 1.72, a = c * Math.PI * 2, thin = (1 - Math.pow(r, 2.2) * 0.86) * Math.min(1, 0.05 + r * 9);
      const chord = (0.085 + 0.1 * Math.exp(-r * 5)) * thin, thick = (0.026 + 0.045 * Math.exp(-r * 5)) * thin;
      return { at: [side * (shut ? tucked(x) : x), Math.sin(a) * thick * (Math.cos(a) > 0 ? 1 : 0.75), (shut ? Math.min(lead(x), 0.13) : lead(x)) - chord + Math.cos(a) * chord], uv: white, station: x };
    }, { closed: true });
    const sleeve = arm(false);
    sleeve.morphAttributes.position = [arm(true).getAttribute("position")];
    parts.push(sleeve);
    const g = mergeGeometries(parts);
    const shoulder = new THREE.Matrix4().makeTranslation(side * 0.16, 0.08, 0.2);
    g.applyMatrix4(shoulder);
    g.morphAttributes.position![0]!.applyMatrix4(shoulder);
    const bones = Array.from({ length: 8 }, (_, k) => {
      const bone = new THREE.Bone();
      bone.position.set(side * (k ? STEP : 0.16), k ? 0 : 0.08, k ? 0 : 0.2);
      bone.rotation.order = "YZX";
      return bone;
    });
    bones.forEach((bone, k) => k && bones[k - 1]!.add(bone));
    const station = g.getAttribute("station");
    const mesh = skin(g, bones, (n) => station.getX(n) / STEP);
    return { side, bones, mesh };
  });

  const tail = [-3, -2, -1, 0, 1, 2, 3].map((k) => {
    const plume = new THREE.Group();
    plume.position.set(k * 0.014, -Math.abs(k) * 0.006, -0.5);
    const g = feather({ root: [0, 0.04 - Math.abs(k) * 0.008, 0], turn: Math.PI / 2, length: 0.86 - Math.abs(k) * 0.035, width: 0.13, tile: RECTRIX, curve: 0, droop: 0.02, tilt: k * 0.02, point: 2.6 }, 1);
    plume.add(solid(new THREE.Mesh(g, material)));
    bird.add(plume);
    return { k, plume };
  });

  /** Sừng: mỏ, mắt, vuốt. Màu nằm ở đỉnh. */
  const tinted = (g: THREE.BufferGeometry, tint: (x: number, y: number, z: number) => THREE.Color) => {
    const at = g.getAttribute("position");
    const plain = new THREE.BufferGeometry();
    plain.setAttribute("position", at);
    plain.setAttribute("normal", g.getAttribute("normal"));
    plain.setAttribute("color", new THREE.Float32BufferAttribute(Array.from({ length: at.count }, (_, n) => tint(at.getX(n), at.getY(n), at.getZ(n)).toArray()).flat(), 3));
    plain.setIndex(g.index);
    return plain;
  };
  const ink = new THREE.Color("#0c0c0f"), slate = new THREE.Color("#4a4c55"), cere = new THREE.Color("#8d8a90"), brown = new THREE.Color("#4a1016");
  const flat = () => ink;

  // Chân gập dưới bụng, chỉ duỗi ra khi bổ nhào hoặc đậu.
  const legs = [-1, 1].map((side) => {
    const leg = new THREE.Group();
    leg.position.set(side * 0.1, -0.14, 0.02);
    const thigh = new THREE.LatheGeometry([[0.0, -0.2], [0.03, -0.19], [0.05, -0.12], [0.075, -0.02], [0.08, 0.06], [0.05, 0.11]].map(([r, y]) => new THREE.Vector2(r, y)), 14);
    thigh.setAttribute("uv", new THREE.Float32BufferAttribute(Array.from({ length: thigh.getAttribute("position").count }, () => white).flat(), 2));
    leg.add(solid(new THREE.Mesh(thigh, material)));
    const claws = [tinted(new THREE.CylinderGeometry(0.021, 0.018, 0.2, 10).translate(0, -0.25, 0), () => slate)];
    for (const turn of [-0.6, 0, 0.6, Math.PI]) {
      const path = new THREE.QuadraticBezierCurve3(new THREE.Vector3(0, -0.33, 0), new THREE.Vector3(0, -0.33, 0.1), new THREE.Vector3(0, -0.42, 0.17));
      const toe = new THREE.TubeGeometry(path, 8, 0.02, 8);
      const at = toe.getAttribute("position") as THREE.BufferAttribute;
      const mid = new THREE.Vector3(), p = new THREE.Vector3();
      for (let n = 0; n < at.count; n++) {
        const t = Math.floor(n / 9) / 8;
        path.getPointAt(t, mid);
        p.fromBufferAttribute(at, n).sub(mid).multiplyScalar(1 - Math.pow(t, 2.2) * 0.95).add(mid);
        at.setXYZ(n, p.x, p.y, p.z);
      }
      claws.push(tinted(toe.rotateY(turn), (_x, y) => (y < -0.36 ? ink : slate)));
    }
    leg.add(solid(new THREE.Mesh(mergeGeometries(claws), horn)));
    bird.add(leg);
    return leg;
  });

  // Thân và đầu: cổ là khớp mềm, để đầu giữ yên và nhìn quanh được khi thân nghiêng.
  const spine = new THREE.Bone(), head = new THREE.Bone();
  head.position.set(0, 0.06, 0.52);
  head.rotation.order = "YXZ";
  spine.add(head);
  const trunk = loft(
    [[-0.8, 0.012, 0.01, 0.05], [-0.55, 0.075, 0.058, 0.035], [-0.25, 0.148, 0.125, 0.005], [0.05, 0.208, 0.19, -0.02], [0.3, 0.222, 0.205, -0.015], [0.48, 0.186, 0.18, 0.025], [0.62, 0.162, 0.158, 0.07], [0.76, 0.158, 0.152, 0.098], [0.87, 0.135, 0.132, 0.1], [0.95, 0.092, 0.095, 0.09], [1.0, 0.05, 0.055, 0.08]],
    56, 40, (u, z) => [u / 2, THREE.MathUtils.clamp((z - TAIL_END) / (FACE - TAIL_END), 0.002, 0.998)],
  );
  const at = trunk.getAttribute("position");
  skin(trunk, [spine, head], (n) => THREE.MathUtils.smoothstep(at.getZ(n), 0.4, 0.68));
  const none = (): [number, number] => [0, 0];
  const face = [
    // Mỏ quặp: gốc xám nhạt, ngọn đen; mỏ dưới ngắn hơn.
    tinted(loft([[0.93, 0.074, 0.064, 0.1], [0.99, 0.062, 0.058, 0.096], [1.04, 0.046, 0.049, 0.083], [1.08, 0.031, 0.041, 0.06], [1.108, 0.017, 0.031, 0.026], [1.116, 0.003, 0.012, -0.018]], 20, 18, none), (_x, _y, z) => cere.clone().lerp(slate, THREE.MathUtils.smoothstep(z, 0.99, 1.02)).lerp(ink, THREE.MathUtils.smoothstep(z, 1.03, 1.12))),
    tinted(loft([[0.92, 0.062, 0.034, 0.045], [1.0, 0.048, 0.024, 0.036], [1.06, 0.03, 0.016, 0.028], [1.1, 0.004, 0.004, 0.026]], 12, 14, none), () => slate),
  ];
  for (const x of [-1, 1]) {
    face.push(
      tinted(new THREE.SphereGeometry(0.036, 20, 16).translate(x * 0.128, 0.135, 0.845), flat),
      tinted(new THREE.TorusGeometry(0.036, 0.0075, 10, 28).rotateY(x * 1.28).translate(x * 0.142, 0.136, 0.85), () => brown),
      tinted(new THREE.SphereGeometry(0.009, 10, 8).scale(0.6, 0.8, 1.2).translate(x * 0.058, 0.112, 0.985), flat),
    );
  }
  const mask = mergeGeometries(face);
  mask.translate(-head.position.x, -head.position.y, -head.position.z);
  head.add(solid(new THREE.Mesh(mask, horn)));

  /**
   * `beat`: pha vỗ cánh. `power`: 0 = lượn, 1 = vỗ mạnh. `fold`: cụp cánh để lao. `flare`: hãm, xoè đuôi, duỗi vuốt.
   * `rest`: xếp cánh dọc thân. `stand`: chân đứng thẳng, dài đúng `reach` để vuốt bám yên một chỗ dù thân nhún.
   * `steer`: đang vòng sang bên nào. `look`: hướng đầu so với thân [ngang, dọc, nghiêng].
   */
  function pose(beat: number, power: number, fold: number, flare: number, steer: number, look: readonly [number, number, number], rest: number, stand: number, reach: number, pitch: number) {
    const up = Math.max(0, -Math.sin(beat)) * power; // đang kéo cánh lên: co cổ tay lại cho nhẹ
    const down = Math.max(0, Math.sin(beat)) * power;
    for (const { side, bones, mesh } of wings) {
      mesh.morphTargetInfluences![0] = THREE.MathUtils.clamp(rest, 0, 1);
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
        bone.rotation.set(mix(twist, k === 0 ? 1.02 : 0, rest), side * mix(sweep, folded, rest), side * mix(lift, k === 0 ? -0.13 : -0.015, rest));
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
  return { bird, pose, material, map };
}
