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
const COLOR_FALLBACK = 'rgba(40, 96, 160, 0.22)';

function random(min: number, max: number): number {
  return min + Math.random() * (max - min);
}

function wrap(value: number, max: number): number {
  const size = Math.max(1, max);
  return ((value % size) + size) % size;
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

interface DrawParticlesOptions {
  context: CanvasRenderingContext2D;
  canvas: HTMLCanvasElement;
  particles: Particle[];
  width: number;
  height: number;
  dpr: number;
  color: string;
  delta: number;
}

function drawParticles({
  context,
  canvas,
  particles,
  width,
  height,
  dpr,
  color,
  delta,
}: DrawParticlesOptions): void {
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

interface ParticleState {
  width: number;
  height: number;
  dpr: number;
  particles: Particle[];
  lastDraw: number;
}

/** 只调整 backing store；已有粒子按新尺寸回卷，不重建。 */
function resizeParticles(
  state: ParticleState,
  host: HTMLDivElement,
  canvas: HTMLCanvasElement,
  count: number,
): void {
  const rect = host.getBoundingClientRect();
  const nextWidth = Math.max(0, rect.width);
  const nextHeight = Math.max(0, rect.height);
  const nextDpr = Math.min(2, window.devicePixelRatio || 1);
  const unchanged =
    Math.abs(nextWidth - state.width) < 1 &&
    Math.abs(nextHeight - state.height) < 1 &&
    Math.abs(nextDpr - state.dpr) < 0.01;
  if (unchanged) return;
  state.width = nextWidth;
  state.height = nextHeight;
  state.dpr = nextDpr;
  const backingWidth = Math.max(1, Math.round(nextWidth * nextDpr));
  const backingHeight = Math.max(1, Math.round(nextHeight * nextDpr));
  if (canvas.width !== backingWidth) canvas.width = backingWidth;
  if (canvas.height !== backingHeight) canvas.height = backingHeight;
  if (!state.particles.length) {
    if (nextWidth > 0 && nextHeight > 0) {
      state.particles = Array.from({ length: count }, () => createParticle(nextWidth, nextHeight));
    }
  } else {
    for (const particle of state.particles) {
      particle.x = wrap(particle.x, nextWidth);
      particle.y = wrap(particle.y, nextHeight);
    }
  }
  state.lastDraw = 0;
}

interface ParticleLoop {
  start: () => void;
  stop: () => void;
  onVisibility: () => void;
}

/** 30fps 上限、隐藏暂停；绘制状态与挂载/清理解耦。 */
function createParticleLoop(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  state: ParticleState,
  color: string,
): ParticleLoop {
  let frameId = 0;
  let paused = document.hidden;

  function schedule(): void {
    if (!paused && !frameId) frameId = window.requestAnimationFrame(draw);
  }

  function draw(now: number): void {
    frameId = 0;
    if (paused) return;
    if (now - state.lastDraw >= FRAME_INTERVAL) {
      const delta = state.lastDraw ? Math.min(now - state.lastDraw, 100) : FRAME_INTERVAL;
      state.lastDraw = now;
      if (state.width > 0 && state.height > 0 && state.particles.length) {
        drawParticles({
          context: ctx,
          canvas,
          particles: state.particles,
          width: state.width,
          height: state.height,
          dpr: state.dpr,
          color,
          delta,
        });
      }
    }
    schedule();
  }

  const onVisibility = () => {
    paused = document.hidden;
    if (paused) {
      if (frameId) window.cancelAnimationFrame(frameId);
      frameId = 0;
      return;
    }
    state.lastDraw = 0;
    schedule();
  };

  const stop = () => {
    if (frameId) window.cancelAnimationFrame(frameId);
    frameId = 0;
  };

  return { start: schedule, stop, onVisibility };
}

/** DPR ≤2、预分配粒子、30fps 上限、页面隐藏暂停；返回卸载清理函数。 */
function mountParticles(
  host: HTMLDivElement,
  canvas: HTMLCanvasElement,
  count: number,
): () => void {
  const context = canvas.getContext('2d');
  if (!context) return () => {};
  // 运行时颜色唯一来源：--sd-particle（02-ui §2.10）。深色由 CSS 隐藏画布。
  const color =
    getComputedStyle(document.documentElement).getPropertyValue('--sd-particle').trim() ||
    COLOR_FALLBACK;
  const state: ParticleState = { width: 0, height: 0, dpr: 1, particles: [], lastDraw: 0 };
  const loop = createParticleLoop(canvas, context, state, color);

  resizeParticles(state, host, canvas, count);
  const observer = new ResizeObserver(() => resizeParticles(state, host, canvas, count));
  observer.observe(host);
  loop.start();
  document.addEventListener('visibilitychange', loop.onVisibility);

  return () => {
    observer.disconnect();
    document.removeEventListener('visibilitychange', loop.onVisibility);
    loop.stop();
    state.particles = [];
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
