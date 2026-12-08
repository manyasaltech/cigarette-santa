(function initSnowfall() {
  const canvas = document.getElementById('snow-canvas');
  if (!canvas) return;
  const ctx = canvas.getContext('2d', { alpha: true });
  if (!ctx) return;

  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const lowEndHint =
    (navigator.deviceMemory && navigator.deviceMemory <= 4) ||
    (navigator.hardwareConcurrency && navigator.hardwareConcurrency <= 4);

  let width = 0;
  let height = 0;
  let flakes = [];
  let rafId = null;
  let lastFrameTs = 0;

  // Pre-render two lightweight offscreen snowflake sprites to avoid expensive path/arc calls per frame
  function makeSprite(rgb, size) {
    const off = document.createElement('canvas');
    off.width = size;
    off.height = size;
    const octx = off.getContext('2d');
    const c = size / 2;
    const grad = octx.createRadialGradient(c, c, 0.5, c, c, c);
    grad.addColorStop(0, `rgba(${rgb}, 0.95)`);
    grad.addColorStop(0.5, `rgba(${rgb}, 0.45)`);
    grad.addColorStop(1, `rgba(${rgb}, 0)`);
    octx.fillStyle = grad;
    octx.fillRect(0, 0, size, size);
    return off;
  }

  const snowSprite = makeSprite('255, 250, 240', 14);
  const goldSprite = makeSprite('242, 213, 138', 14);

  function getTargetFps() {
    if (width < 768 || lowEndHint) return 24;
    return 36;
  }

  function resize() {
    width = window.innerWidth;
    height = window.innerHeight;
    const isMobile = width < 768;
    const dpr = isMobile || lowEndHint ? 1 : Math.min(window.devicePixelRatio || 1, 1.5);

    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const maxFlakes = isMobile || lowEndHint ? 16 : 34;
    const areaFlakes = Math.floor((width * height) / 36000);
    const targetCount = reducedMotion
      ? Math.min(12, maxFlakes)
      : Math.max(10, Math.min(maxFlakes, areaFlakes));

    flakes = Array.from({ length: targetCount }, () => createFlake(true));
  }

  function createFlake(randomY) {
    return {
      x: Math.random() * width,
      y: randomY ? Math.random() * height : -14,
      size: 5 + Math.random() * 7,
      vy: 0.45 + Math.random() * 0.75,
      vx: (Math.random() - 0.5) * 0.3,
      phase: Math.random() * Math.PI * 2,
      alpha: 0.24 + Math.random() * 0.36,
      gold: Math.random() < 0.22,
    };
  }

  function renderFrame(stepMultiplier) {
    ctx.clearRect(0, 0, width, height);
    for (let i = 0; i < flakes.length; i += 1) {
      const f = flakes[i];
      if (stepMultiplier > 0) {
        f.phase += 0.02 * stepMultiplier;
        f.x += (f.vx + Math.sin(f.phase) * 0.25) * stepMultiplier;
        f.y += f.vy * stepMultiplier;

        if (f.y > height + 14) {
          flakes[i] = createFlake(false);
        } else if (f.x > width + 14) {
          f.x = -12;
        } else if (f.x < -14) {
          f.x = width + 12;
        }
      }

      ctx.globalAlpha = f.alpha;
      ctx.drawImage(f.gold ? goldSprite : snowSprite, f.x, f.y, f.size, f.size);
    }
    ctx.globalAlpha = 1;
  }

  function loop(ts) {
    if (document.hidden) {
      rafId = null;
      return;
    }

    const frameInterval = 1000 / getTargetFps();
    if (ts - lastFrameTs >= frameInterval) {
      const dt = lastFrameTs ? Math.min((ts - lastFrameTs) / 16.67, 3) : 1;
      lastFrameTs = ts;
      renderFrame(dt);
    }
    rafId = window.requestAnimationFrame(loop);
  }

  function start() {
    if (reducedMotion) {
      renderFrame(0);
      return;
    }
    if (!rafId && !document.hidden) {
      lastFrameTs = 0;
      rafId = window.requestAnimationFrame(loop);
    }
  }

  let resizeTimer = null;
  window.addEventListener(
    'resize',
    () => {
      window.clearTimeout(resizeTimer);
      resizeTimer = window.setTimeout(() => {
        resize();
        if (reducedMotion) renderFrame(0);
      }, 150);
    },
    { passive: true }
  );

  document.addEventListener('visibilitychange', () => {
    if (document.hidden && rafId) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    } else if (!document.hidden) {
      start();
    }
  });

  resize();
  start();
})();
