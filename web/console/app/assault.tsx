"use client";

import { useEffect, useRef, useState } from "react";

/**
 * Hình động ở đầu trang: lưỡi đỏ (lệnh từ khoá bị lộ) lao vào bức tường giáp (Guard) rồi vỡ vụn, phiến giáp bị
 * đánh lùi lại và nảy về. Quyền nằm yên phía sau. Bấm vào hình để phóng thêm một đòn.
 */
const ROWS = 19;
const SLOPE = -0.5;
const LEN = Math.hypot(1, SLOPE);

type Blade = { y: number; tip: number; length: number; width: number; speed: number; dark: boolean; hit: boolean };
type Shard = { x: number; y: number; vx: number; vy: number; angle: number; spin: number; size: number; life: number; white: boolean };

function createScene() {
  const rows = Array.from({ length: ROWS }, () => ({ offset: 0, velocity: 0, heat: 0 }));
  let blades: Blade[] = [];
  let shards: Shard[] = [];
  let width = 0;
  let height = 0;
  let wait = 0;
  let count = 0;

  const wall = () => width * (width > 900 ? 0.68 : 0.52);
  const top = () => height * -0.09;
  const rowHeight = () => (height * 1.12) / ROWS;

  function strike(y: number, power: number) {
    const x = wall();
    rows.forEach((row, i) => {
      const distance = Math.abs(top() + (i + 0.5) * rowHeight() - y) / rowHeight();
      const force = Math.exp(-(distance * distance) / 5) * power;
      row.velocity += force * 340;
      row.heat = Math.min(1, row.heat + force);
    });
    for (let i = 0; i < 10 + power * 22; i++) {
      const angle = Math.PI + (Math.random() - 0.5) * 2.3;
      const speed = 120 + Math.random() * 520 * power;
      shards.push({
        x: x - 4,
        y: y + (Math.random() - 0.5) * 26,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 60,
        angle: Math.random() * 6,
        spin: (Math.random() - 0.5) * 14,
        size: 4 + Math.random() * 15 * power,
        life: 1,
        white: Math.random() < 0.18,
      });
    }
  }

  function launch(y?: number) {
    const big = y !== undefined || count++ % 4 === 0;
    blades.push({
      y: y ?? height * (0.22 + Math.random() * 0.52),
      tip: -width * 0.36,
      length: width * (big ? 0.3 : 0.12 + Math.random() * 0.14),
      width: big ? 30 + Math.random() * 14 : 5 + Math.random() * 13,
      speed: width * (0.75 + Math.random() * 0.5),
      dark: !big && Math.random() < 0.4,
      hit: false,
    });
  }

  function step(dt: number) {
    wait -= dt;
    if (wait <= 0) {
      launch();
      wait = 0.35 + Math.random() * 0.75;
    }
    for (const blade of blades) {
      blade.tip += blade.speed * dt;
      if (!blade.hit && blade.tip >= 0) {
        blade.hit = true;
        strike(blade.y, Math.min(1, blade.width / 34));
      }
    }
    blades = blades.filter((b) => b.tip < b.length);
    for (const s of shards) {
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vy += 520 * dt;
      s.vx *= 1 - 1.2 * dt;
      s.angle += s.spin * dt;
      s.life -= dt * 0.95;
    }
    shards = shards.filter((s) => s.life > 0);
    for (const row of rows) {
      row.velocity += (-150 * row.offset - 11 * row.velocity) * dt;
      row.offset += row.velocity * dt;
      row.heat = Math.max(0, row.heat - dt * 1.7);
    }
  }

  function draw(ctx: CanvasRenderingContext2D, font: string) {
    ctx.clearRect(0, 0, width, height);
    const x0 = wall();
    const h = rowHeight();

    // Quyền ở phía sau bức tường.
    const tagX = Math.min(x0 + Math.min(width * 0.2, 262), width - (width > 900 ? 134 : 108));
    ctx.font = `700 ${width > 900 ? 19 : 14}px ${font}`;
    ctx.textBaseline = "middle";
    [["Upgrade", "authority", 0.38], ["Mint", "authority", 0.62]].forEach(([a, b, at]) => {
      const y = height * (at as number);
      ctx.fillStyle = "#e01936";
      ctx.beginPath();
      ctx.moveTo(tagX, y - 24);
      ctx.lineTo(tagX + 5, y - 28);
      ctx.lineTo(tagX + 5, y + 24);
      ctx.lineTo(tagX, y + 28);
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.fillText(a as string, tagX + 16, y - 11);
      ctx.fillText(b as string, tagX + 16, y + 13);
    });

    // Lưỡi tấn công: phần đã chạm tường thì biến mất, chỉ vẽ phần còn ở ngoài.
    for (const b of blades) {
      const head = Math.min(b.tip, 0);
      // Đuôi không kéo sang vùng chữ.
      const tail = Math.max(b.tip - b.length, -width * (width > 900 ? 0.2 : 0.6));
      const at = (d: number) => [x0 + d / LEN, b.y + (d / LEN) * SLOPE] as const;
      const [hx, hy] = at(head);
      const [tx, ty] = at(tail);
      const paint = ctx.createLinearGradient(tx, ty, hx, hy);
      paint.addColorStop(0, "rgb(224 25 54 / 0)");
      paint.addColorStop(0.55, b.dark ? "#6d0c1c" : "#c8102e");
      paint.addColorStop(1, b.dark ? "#8e0d22" : "#ff2d4b");
      ctx.fillStyle = paint;
      ctx.beginPath();
      ctx.moveTo(tx, ty);
      ctx.lineTo(hx, hy - b.width / 2);
      ctx.lineTo(b.hit ? hx : hx + b.width * 1.1, b.hit ? hy + b.width / 2 : hy - b.width * 0.7);
      ctx.lineTo(hx, hy + b.width / 2);
      ctx.fill();
    }

    // Tường giáp: từng phiến lệch nhau, mặt trước trắng, mặt bên xám.
    rows.forEach((row, i) => {
      const t = (i + 0.5) / ROWS;
      const y = top() + i * h;
      // Phiến dài ngắn theo nhịp, như giáp xếp lớp; tường tràn khỏi mép trên và mép dưới.
      const rhythm = [0, 26, 9, 40, 15][i % 5]! / 104;
      const unit = Math.min(width * 0.115, 140);
      const front = unit * (0.62 + 0.34 * Math.sin(Math.PI * t) + rhythm * 0.55);
      const side = unit * 0.3;
      const x = x0 + row.offset - rhythm * unit * 0.22;
      const slant = h * 1.25;
      const gap = 4;
      const warm = Math.round(row.heat * 190);
      const shade = 200 + Math.round(55 * (1 - Math.abs(t - 0.42)));
      const face = ctx.createLinearGradient(x, 0, x + front, 0);
      const tint = (level: number) => `rgb(${level} ${Math.max(20, level - warm)} ${Math.max(40, level + 3 - warm)})`;
      face.addColorStop(0, tint(shade));
      face.addColorStop(1, tint(shade - 62));
      ctx.fillStyle = face;
      ctx.beginPath();
      ctx.moveTo(x, y + slant);
      ctx.lineTo(x + front, y);
      ctx.lineTo(x + front, y + h - gap);
      ctx.lineTo(x, y + h + slant - gap);
      ctx.fill();
      ctx.fillStyle = `rgb(${46 + warm / 2} 48 54)`;
      ctx.beginPath();
      ctx.moveTo(x + front, y);
      ctx.lineTo(x + front + side, y + slant * 0.8);
      ctx.lineTo(x + front + side, y + h + slant * 0.8 - gap);
      ctx.lineTo(x + front, y + h - gap);
      ctx.fill();
    });

    for (const s of shards) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, s.life * 1.6);
      ctx.translate(s.x, s.y);
      ctx.rotate(s.angle);
      ctx.fillStyle = s.white ? "#fff" : "#e01936";
      ctx.beginPath();
      ctx.moveTo(-s.size, s.size * 0.35);
      ctx.lineTo(s.size, 0);
      ctx.lineTo(-s.size * 0.4, -s.size * 0.4);
      ctx.fill();
      ctx.restore();
    }
  }

  return {
    resize: (w: number, h: number) => ((width = w), (height = h)),
    step,
    draw,
    launch,
  };
}

export function Assault() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const scene = useRef<ReturnType<typeof createScene> | null>(null);
  const [paused, setPaused] = useState(false);

  useEffect(() => {
    const el = canvas.current;
    const ctx = el?.getContext("2d");
    if (!el || !ctx) return;
    const s = (scene.current ??= createScene());
    const still = paused || matchMedia("(prefers-reduced-motion: reduce)").matches;
    const font = getComputedStyle(el).fontFamily;
    let frame = 0;
    let last = 0;
    let visible = true;

    const loop = (now: number) => {
      s.step(Math.min(0.033, (now - (last || now)) / 1000));
      last = now;
      s.draw(ctx, font);
      frame = visible ? requestAnimationFrame(loop) : 0;
    };
    const resize = new ResizeObserver(() => {
      const scale = Math.min(devicePixelRatio || 1, 2);
      el.width = el.clientWidth * scale;
      el.height = el.clientHeight * scale;
      ctx.setTransform(scale, 0, 0, scale, 0, 0);
      s.resize(el.clientWidth, el.clientHeight);
      s.draw(ctx, font);
    });
    resize.observe(el);
    const seen = new IntersectionObserver(([entry]) => {
      visible = !still && entry!.isIntersecting;
      if (visible && !frame) {
        last = 0;
        frame = requestAnimationFrame(loop);
      }
    });
    seen.observe(el);
    // Người chọn giảm chuyển động thì xem một khung hình tĩnh, giữa lúc va chạm.
    if (still && !paused) {
      s.resize(el.clientWidth, el.clientHeight);
      for (let i = 0; i < 110; i++) s.step(0.02);
    }
    document.fonts?.ready.then(() => s.draw(ctx, font));
    return () => {
      visible = false;
      cancelAnimationFrame(frame);
      resize.disconnect();
      seen.disconnect();
    };
  }, [paused]);

  return (
    <div className="assault">
      <canvas
        ref={canvas}
        role="img"
        aria-label="Red blades from a leaked key shatter against the Guard, a wall of white armour plates. The upgrade and mint authorities sit untouched behind it."
        onPointerDown={(e) => {
          if (!paused) scene.current?.launch(e.nativeEvent.offsetY);
        }}
      />
      <button type="button" className="link assault-toggle" onClick={() => setPaused(!paused)}>
        {paused ? "Resume animation" : "Pause animation"}
      </button>
    </div>
  );
}
