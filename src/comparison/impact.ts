import type { Camera, Vector3 } from 'three/webgpu';
import type { Beat } from './exchange';

// Hand-cut star, dry-brush tails and flying flecks. Reflect the plate for the other corner.
export function burst(
  ctx: CanvasRenderingContext2D,
  camera: Camera,
  point: Vector3,
  beat: Beat,
  time: number,
) {
  const { width, height } = ctx.canvas;
  const hit = point.project(camera);
  const u = (time - beat.at) / 0.24;
  const size = Math.min(width, height) * 0.19 * (0.68 + Math.sqrt(u) * 0.6);
  ctx.save();
  ctx.translate(((1 + hit.x) * width) / 2, ((1 - hit.y) * height) / 2);
  ctx.scale(beat.corner === 0 ? size : -size, size);
  ctx.rotate(beat.type === 'uppercut' ? -0.85 : -0.2);
  ctx.globalAlpha = Math.min(1, 2 - 2 * u);
  ctx.lineJoin = 'miter';
  ctx.miterLimit = 4;
  const plate = new Path2D(
    'M-.83 .14 L-.18 -.04 L-.49 -.68 L-.08 -.31 L.04 -.96 L.11 -.29 L.55 -.71 L.32 -.24 L1.25 -.36 L.41 -.04 L.94 .24 L.26 .16 L.36 .6 L.04 .23 L-.12 .78 L-.18 .23 Z',
  );
  if (u < 0.68) {
    ctx.strokeStyle = '#100c20';
    ctx.lineWidth = 0.05;
    ctx.stroke(plate);
    ctx.fillStyle = '#ff9a12';
    ctx.fill(plate);
    ctx.save();
    ctx.scale(0.74, 0.72);
    ctx.fillStyle = '#fff7db';
    ctx.fill(plate);
    ctx.restore();
  }
  for (let i = 0; i < 24; i++) {
    const angle = i * 2.4;
    const d = 0.34 + (i % 5) * 0.08 + u * 0.68;
    ctx.save();
    ctx.rotate(angle);
    ctx.fillStyle = i % 3 === 0 ? '#ffb21a' : '#fff6d2';
    ctx.beginPath();
    ctx.moveTo(d, -0.021);
    ctx.lineTo(d + 0.09 + (i % 4) * 0.16, 0);
    ctx.lineTo(d + 0.045, 0.019);
    ctx.fill();
    ctx.restore();
  }
  ctx.restore();
}
