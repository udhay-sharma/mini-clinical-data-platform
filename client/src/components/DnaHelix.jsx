import React, { useEffect, useRef } from 'react';

// Decorative 3D DNA double helix inside a faint glass cube using pure Canvas 2D perspective projection.
// No Three.js and no patient data. Supports slow auto-rotation, drag-to-spin with inertia,
// hover bending/glow with spring-back, and respects prefers-reduced-motion.
export default function DnaHelix() {
  const canvasRef = useRef(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const reduced =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    let width = 520;
    let height = 520;
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    function resize() {
      const rect = canvas.parentElement?.getBoundingClientRect();
      width = Math.max(300, Math.floor(rect?.width || 520));
      height = Math.max(300, Math.floor(rect?.height || 520));
      canvas.width = Math.floor(width * dpr);
      canvas.height = Math.floor(height * dpr);
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }

    resize();
    window.addEventListener('resize', resize);

    // Rotation and interaction state
    let rotY = 0.55;
    let rotX = 0.24;
    let velY = 0.0055;
    let velX = 0;
    let dragging = false;
    let lastX = 0;
    let lastY = 0;
    let pointerX = -9999;
    let pointerY = -9999;

    // Precompute glass cube corners & edges (sized so corners never clip during rotation)
    const cubeSize = 1.02;
    const cubeVerts = [];
    for (let sx of [-1, 1]) {
      for (let sy of [-1, 1]) {
        for (let sz of [-1, 1]) {
          cubeVerts.push({ x: sx * cubeSize, y: sy * cubeSize, z: sz * cubeSize });
        }
      }
    }
    const cubeEdges = [
      [0, 1], [2, 3], [4, 5], [6, 7],
      [0, 2], [1, 3], [4, 6], [5, 7],
      [0, 4], [1, 5], [2, 6], [3, 7],
    ];

    // Helix geometry constants
    const samples = 110;
    const strandCount = 12; // 12 thin flowing micro-strands around each backbone
    const rungCount = 19;
    const helixHeight = 1.68;
    const baseRadius = 0.44;
    const turns = 2.0;

    // Per-sample spring-bend state so hovered strands bend smoothly then spring back
    const bendA = Array.from({ length: samples }, () => ({ x: 0, y: 0, vx: 0, vy: 0, glow: 0 }));
    const bendB = Array.from({ length: samples }, () => ({ x: 0, y: 0, vx: 0, vy: 0, glow: 0 }));

    function project(x, y, z) {
      const cosY = Math.cos(rotY);
      const sinY = Math.sin(rotY);
      const x1 = x * cosY - z * sinY;
      const z1 = x * sinY + z * cosY;

      const cosX = Math.cos(rotX);
      const sinX = Math.sin(rotX);
      const y2 = y * cosX - z1 * sinX;
      const z2 = y * sinX + z1 * cosX;

      const fov = 4.5;
      const scale = (Math.min(width, height) * 0.345 * fov) / (fov + z2 + 1.85);
      return {
        sx: width * 0.5 + x1 * scale,
        sy: height * 0.5 + y2 * scale,
        z: z2,
        scale,
      };
    }

    function lerpColor(t) {
      // Teal (#0E9F9A) -> Mint (#3EE6B5) -> Soft green (#5EEA8D)
      const c0 = t < 0.5 ? [14, 159, 154] : [62, 230, 181];
      const c1 = t < 0.5 ? [62, 230, 181] : [94, 234, 141];
      const u = t < 0.5 ? t * 2 : (t - 0.5) * 2;
      const r = Math.round(c0[0] + (c1[0] - c0[0]) * u);
      const g = Math.round(c0[1] + (c1[1] - c0[1]) * u);
      const b = Math.round(c0[2] + (c1[2] - c0[2]) * u);
      return [r, g, b];
    }

    function onPointerDown(e) {
      dragging = true;
      lastX = e.clientX;
      lastY = e.clientY;
      canvas.setPointerCapture?.(e.pointerId);
    }

    function onPointerMove(e) {
      const rect = canvas.getBoundingClientRect();
      pointerX = e.clientX - rect.left;
      pointerY = e.clientY - rect.top;
      if (dragging) {
        const dx = e.clientX - lastX;
        const dy = e.clientY - lastY;
        lastX = e.clientX;
        lastY = e.clientY;
        velY = dx * 0.009;
        velX = dy * 0.006;
        rotY += velY;
        rotX = Math.max(-0.85, Math.min(0.85, rotX + velX));
      }
    }

    function onPointerUp(e) {
      dragging = false;
      canvas.releasePointerCapture?.(e.pointerId);
    }

    function onPointerLeave() {
      pointerX = -9999;
      pointerY = -9999;
      dragging = false;
    }

    canvas.addEventListener('pointerdown', onPointerDown);
    canvas.addEventListener('pointermove', onPointerMove);
    canvas.addEventListener('pointerup', onPointerUp);
    canvas.addEventListener('pointerleave', onPointerLeave);

    let rafId = 0;

    function updateBend(state, px, py) {
      let targetX = 0;
      let targetY = 0;
      let targetGlow = 0;
      const dx = px - pointerX;
      const dy = py - pointerY;
      const dist = Math.hypot(dx, dy);
      if (dist > 0 && dist < 95) {
        const force = (1 - dist / 95) * 20;
        targetX = (dx / dist) * force;
        targetY = (dy / dist) * force;
        targetGlow = 1 - dist / 95;
      }
      state.vx = (state.vx + (targetX - state.x) * 0.16) * 0.72;
      state.vy = (state.vy + (targetY - state.y) * 0.16) * 0.72;
      state.x += state.vx;
      state.y += state.vy;
      state.glow += (targetGlow - state.glow) * 0.18;
    }

    function render() {
      ctx.clearRect(0, 0, width, height);

      if (!reduced && !dragging) {
        rotY += velY;
        rotX = Math.max(-0.85, Math.min(0.85, rotX + velX));
        // Inertia glides back smoothly to gentle slow rotation
        velY = velY * 0.96 + 0.0048 * 0.04;
        velX *= 0.92;
      }

      // Draw back edges of the faint glass cube
      const projectedCube = cubeVerts.map((v) => project(v.x, v.y, v.z));
      ctx.lineWidth = 1;
      for (const [a, b] of cubeEdges) {
        const pa = projectedCube[a];
        const pb = projectedCube[b];
        const avgZ = (pa.z + pb.z) * 0.5;
        if (avgZ > 0) {
          ctx.strokeStyle = 'rgba(62, 230, 181, 0.11)';
          ctx.beginPath();
          ctx.moveTo(pa.sx, pa.sy);
          ctx.lineTo(pb.sx, pb.sy);
          ctx.stroke();
        }
      }

      // Compute backbone points for both helix strands
      const ptsA = [];
      const ptsB = [];
      for (let i = 0; i < samples; i++) {
        const u = i / (samples - 1);
        const y = (u - 0.5) * helixHeight;
        const theta = u * turns * Math.PI * 2;
        const pA = project(Math.cos(theta) * baseRadius, y, Math.sin(theta) * baseRadius);
        const pB = project(
          Math.cos(theta + Math.PI) * baseRadius,
          y,
          Math.sin(theta + Math.PI) * baseRadius
        );
        if (!reduced) {
          updateBend(bendA[i], pA.sx, pA.sy);
          updateBend(bendB[i], pB.sx, pB.sy);
        }
        ptsA.push({ sx: pA.sx + bendA[i].x, sy: pA.sy + bendA[i].y, z: pA.z, glow: bendA[i].glow, u });
        ptsB.push({ sx: pB.sx + bendB[i].x, sy: pB.sy + bendB[i].y, z: pB.z, glow: bendB[i].glow, u });
      }

      // Collect depth-sorted draw primitives (segments + rungs)
      const drawList = [];

      // Base-pair rungs
      for (let k = 0; k < rungCount; k++) {
        const idx = Math.round((k / (rungCount - 1)) * (samples - 1));
        const a = ptsA[idx];
        const b = ptsB[idx];
        const avgZ = (a.z + b.z) * 0.5;
        drawList.push({
          type: 'rung',
          z: avgZ,
          a,
          b,
          u: a.u,
        });
      }

      // Thin flowing micro-strands for each helix backbone
      for (let s = 0; s < strandCount; s++) {
        const spread = (s / (strandCount - 1) - 0.5) * 18;
        const phase = s * 0.55;
        for (let i = 0; i < samples - 1; i++) {
          const a0 = ptsA[i];
          const a1 = ptsA[i + 1];
          const b0 = ptsB[i];
          const b1 = ptsB[i + 1];
          const waveA = Math.sin(a0.u * 14 + phase) * 3;
          const waveB = Math.cos(b0.u * 14 + phase) * 3;

          drawList.push({
            type: 'strand',
            z: (a0.z + a1.z) * 0.5,
            x0: a0.sx + (spread + waveA) * (1 - a0.u * 0.15),
            y0: a0.sy + (spread * 0.25),
            x1: a1.sx + (spread + waveA) * (1 - a1.u * 0.15),
            y1: a1.sy + (spread * 0.25),
            u: a0.u,
            glow: Math.max(a0.glow, a1.glow),
            isCenter: Math.abs(s - (strandCount - 1) / 2) < 1.2,
          });

          drawList.push({
            type: 'strand',
            z: (b0.z + b1.z) * 0.5,
            x0: b0.sx + (spread + waveB) * (1 - b0.u * 0.15),
            y0: b0.sy - (spread * 0.25),
            x1: b1.sx + (spread + waveB) * (1 - b1.u * 0.15),
            y1: b1.sy - (spread * 0.25),
            u: 1 - b0.u,
            glow: Math.max(b0.glow, b1.glow),
            isCenter: Math.abs(s - (strandCount - 1) / 2) < 1.2,
          });
        }
      }

      // Painter's algorithm: draw back first, front last
      drawList.sort((p, q) => q.z - p.z);

      for (const item of drawList) {
        // Map Z (~[-1.2, 1.2]) to brightness factor [0.2, 1.0]
        const depth = Math.max(0.18, Math.min(1, 0.62 - item.z * 0.42));
        const [r, g, b] = lerpColor(item.u);

        if (item.type === 'rung') {
          const glow = Math.max(item.a.glow, item.b.glow);
          const alpha = Math.min(0.9, depth * 0.55 + glow * 0.35);
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = 1.1 + depth * 1.1 + glow * 0.8;
          ctx.beginPath();
          ctx.moveTo(item.a.sx, item.a.sy);
          ctx.lineTo(item.b.sx, item.b.sy);
          ctx.stroke();

          // Small attachment node at each end
          ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${Math.min(1, alpha + 0.25).toFixed(3)})`;
          ctx.beginPath();
          ctx.arc(item.a.sx, item.a.sy, 1.6 + depth * 1.1, 0, Math.PI * 2);
          ctx.arc(item.b.sx, item.b.sy, 1.6 + depth * 1.1, 0, Math.PI * 2);
          ctx.fill();
        } else {
          const baseAlpha = item.isCenter ? 0.85 : 0.42;
          const alpha = Math.min(1, depth * baseAlpha + item.glow * 0.55);
          ctx.strokeStyle = `rgba(${r}, ${g}, ${b}, ${alpha.toFixed(3)})`;
          ctx.lineWidth = (item.isCenter ? 2.6 : 1.35) + depth * 0.65 + item.glow * 1.4;
          ctx.shadowColor = item.isCenter || item.glow > 0.2 ? 'rgba(62, 230, 181, 0.55)' : 'transparent';
          ctx.shadowBlur = item.isCenter ? 10 : item.glow * 12;
          ctx.beginPath();
          ctx.moveTo(item.x0, item.y0);
          ctx.lineTo(item.x1, item.y1);
          ctx.stroke();
          ctx.shadowBlur = 0;
        }
      }

      // Draw front edges of the faint glass cube
      ctx.lineWidth = 1.1;
      for (const [a, b] of cubeEdges) {
        const pa = projectedCube[a];
        const pb = projectedCube[b];
        const avgZ = (pa.z + pb.z) * 0.5;
        if (avgZ <= 0) {
          ctx.strokeStyle = 'rgba(157, 176, 173, 0.22)';
          ctx.beginPath();
          ctx.moveTo(pa.sx, pa.sy);
          ctx.lineTo(pb.sx, pb.sy);
          ctx.stroke();
        }
      }

      if (!reduced) {
        rafId = requestAnimationFrame(render);
      }
    }

    render();

    return () => {
      cancelAnimationFrame(rafId);
      window.removeEventListener('resize', resize);
      canvas.removeEventListener('pointerdown', onPointerDown);
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerup', onPointerUp);
      canvas.removeEventListener('pointerleave', onPointerLeave);
    };
  }, []);

  return (
    <div
      className="relative w-full h-[74vh] min-h-[460px] max-h-[680px] select-none cursor-grab active:cursor-grabbing flex items-center justify-center"
      aria-label="Interactive 3D DNA double helix. Drag to rotate."
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute inset-10 rounded-full blur-3xl opacity-25"
        style={{ background: 'radial-gradient(circle, #3EE6B5 0%, rgba(62,230,181,0) 70%)' }}
      />
      <canvas ref={canvasRef} className="relative z-10 block w-full h-full" />
    </div>
  );
}
