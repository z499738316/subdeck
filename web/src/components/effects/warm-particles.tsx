import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import { useDocumentHidden, useSceneEffects } from './use-scene-effects';

export interface WarmParticlesProps {
  className?: string;
  /** 粒子数量上限，硬上限 48（02-ui §2.10）。 */
  density?: number;
}

interface Particle {
  x: number;
  y: number;
  radius: number;
  driftX: number;
  driftY: number;
  alpha: number;
  phase: number;
}

const MAX_PARTICLES = 48;
const FRAME_INTERVAL = 1000 / 30;
const COLOR_FALLBACK = 'rgba(156, 74, 32, 0.22)';

function random(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function createParticle(width: number, height: number): Particle {
  return {
    x: random(0, Math.max(1, width)),
    y: random(0, Math.max(1, height)),
    radius: random(0.9, 2.4),
    driftX: random(-4, 4),
    driftY: random(-6, -1.5),
    alpha: random(0.25, 0.75),
    phase: random(0, Math.PI * 2),
  };
}

function drawParticles(
  context: CanvasRenderingContext2D,
  canvas: HTMLCanvasElement,
  particles: Particle[],
  width: number,
  height: number,
  dpr: number,
  color: string,
  delta: number,
): void {
  context.clearRect(0, 0, canvas.width, canvas.height);
  context.save();
  context.scale(dpr, dpr);
  context.fillStyle = color;
  for (const particle of particles) {
    particle.phase += delta * 0.00012;
    particle.x += (particle.driftX * delta) / 1000;
    particle.y += (particle.driftY * delta) / 1000;
    if (particle.x < -8) particle.x = width + 8;
    if (particle.x > width + 8) particle.x = -8;
    if (particle.y < -8) particle.y = height + 8;
    if (particle.y > height + 8) particle.y = -8;
    context.globalAlpha = particle.alpha * (0.7 + 0.3 * Math.sin(particle.phase));
    context.beginPath();
    context.arc(particle.x, particle.y, particle.radius, 0, Math.PI * 2);
    context.fill();
  }
  context.restore();
  context.globalAlpha = 1;
}

/** DPR ≤2、预分配粒子、30fps 上限、页面隐藏暂停；返回卸载清理函数。 */
function mountParticles(
  host: HTMLDivElement,
  canvas: HTMLCanvasElement,
  count: number,
): () => void {
  const context = canvas.getContext('2d');
  if (!context) return () => {};
  const color =
    getComputedStyle(document.documentElement).getPropertyValue('--color-particle').trim() ||
    COLOR_FALLBACK;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let particles: Particle[] = [];
  let frameId = 0;
  let lastDraw = 0;
  let paused = document.hidden;

  const resize = () => {
    const rect = host.getBoundingClientRect();
    width = Math.max(0, rect.width);
    height = Math.max(0, rect.height);
    dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.max(1, Math.round(width * dpr));
    canvas.height = Math.max(1, Math.round(height * dpr));
    particles = Array.from({ length: count }, () => createParticle(width, height));
  };

  const draw = (now: number) => {
    frameId = window.requestAnimationFrame(draw);
    if (paused || now - lastDraw < FRAME_INTERVAL) return;
    const delta = Math.min(now - lastDraw, 100);
    lastDraw = now;
    drawParticles(context, canvas, particles, width, height, dpr, color, delta);
  };

  const onVisibility = () => {
    paused = document.hidden;
  };

  resize();
  const observer = new ResizeObserver(resize);
  observer.observe(host);
  frameId = window.requestAnimationFrame(draw);
  document.addEventListener('visibilitychange', onVisibility);

  return () => {
    observer.disconnect();
    document.removeEventListener('visibilitychange', onVisibility);
    window.cancelAnimationFrame(frameId);
  };
}

export function WarmParticles({ className, density = MAX_PARTICLES }: WarmParticlesProps) {
  const { enabled } = useSceneEffects();
  const hidden = useDocumentHidden();
  const hostRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const count = Math.min(MAX_PARTICLES, Math.max(6, Math.floor(density)));

  useEffect(() => {
    if (!enabled || !hostRef.current || !canvasRef.current) return;
    return mountParticles(hostRef.current, canvasRef.current, count);
  }, [count, enabled]);

  return (
    <div
      ref={hostRef}
      aria-hidden="true"
      data-sd-particle-state={enabled ? (hidden ? 'paused' : 'on') : 'off'}
      className={cn('sd-particles', className)}
    >
      {enabled ? <canvas ref={canvasRef} data-testid="warm-particles" /> : null}
    </div>
  );
}
