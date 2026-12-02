import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';

const SQL_HINDI_JOKES = [
  'Bina WHERE clause ke DELETE chalana matlab aankh band karke bike chalana! 💀',
  'Production mein DROP TABLE? Bhai itna confidence toh mere paas interview mein bhi nahi tha! 😭',
  'Senior dev: "Chhota sa ALTER hai." — 2 ghante baad pura prod down! 🔥',
  'SELECT * FROM Life WHERE Tension = 0; — 0 rows affected! 🥲',
  'Bhai ne backup nahi liya aur bola "Bhagwan bharose deploy karte hain!" 🙏',
  '2 AM ko stored procedure kisne alter kiya? DDL History sab dekh raha hai! 👀',
  'ROLLBACK ka option sirf SQL mein hota hai, zindagi mein nahi! 🎧',
  'Junior: "Sir localhost pe chal raha hai!" — Toh laptop client ko de de bhai! 🤡',
  'Jo banda bina transaction ke UPDATE chalaye, usse bada khatron ka khiladi koi nahi! ⚡',
  'JOIN lagana aasaan hai, par sahi condition lagana — woh asli chess hai! ♟️',
  'Client: "Bas ek chhota column add karna hai." — Pura schema hil gaya bhai! 🫠',
  'NULL aur empty string dono alag hote hain, par samajhne mein 3 bug lag jaate hain! 🐛',
  'Query 20 second le rahi hai? Index laga le bhai, jaadu nahi hoga! ⏳',
  'Friday 6 PM ko deployment? Bhai weekend se koi dushmani hai kya? 😂',
  'TRUNCATE karne ke baad yaad aaya — arey yeh toh production DB tha! 💀',
  'Har developer ki life mein ek baar "Oops, wrong database!" moment aata hi hai! 🎯',
];

function pickRandomJoke(exclude?: string): string {
  const pool = exclude ? SQL_HINDI_JOKES.filter((j) => j !== exclude) : SQL_HINDI_JOKES;
  return pool[Math.floor(Math.random() * pool.length)] ?? SQL_HINDI_JOKES[0];
}

interface Props {
  size?: number;
  showBubble?: boolean;
}

/**
 * 3D Cel-Shaded Anime "Code Neko" Mascot:
 * - Chibi cat with pointed ears, DJ headphones, blinking anime eyes, ":3" mouth, and swishing tail
 * - Bobs & grooves, follows cursor, and jump-flips with a new SQL quote when clicked
 */
export default function Chronicle3D({ size = 220, showBubble = false }: Props) {
  const hostRef = useRef<HTMLDivElement>(null);
  const pointerRef = useRef({ tx: 0, ty: 0, cx: 0, cy: 0, flipBoost: 0, jumpBoost: 0 });
  const [joke, setJoke] = useState<string>(() => pickRandomJoke());
  const [thinking, setThinking] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);
  const timerRef = useRef<number | null>(null);

  const loadNewJoke = () => {
    if (timerRef.current) window.clearTimeout(timerRef.current);
    setThinking(true);
    // Show thinking/typing animation briefly before revealing the next Hindi/Gujarati joke
    timerRef.current = window.setTimeout(() => {
      setJoke((prev) => pickRandomJoke(prev));
      setThinking(false);
    }, 450);
  };

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const readThemeAccents = () => {
      const cs = getComputedStyle(document.documentElement);
      const accent = cs.getPropertyValue('--accent').trim() || '#6366f1';
      const hover = cs.getPropertyValue('--accent-hover').trim() || accent;
      return {
        accent: new THREE.Color(accent),
        hover: new THREE.Color(hover),
      };
    };
    const initialAccents = readThemeAccents();

    let renderer: THREE.WebGLRenderer;
    try {
      renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true });
    } catch {
      setWebglFailed(true);
      return;
    }

    const onContextLost = (e: Event) => {
      e.preventDefault();
      setWebglFailed(true);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost);

    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(size, size);
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(35, 1, 0.1, 100);
    camera.position.set(0, 0.68, 5.5);
    camera.lookAt(0, 0.3, 0);

    scene.add(new THREE.AmbientLight(0xffffff, 1.35));
    const keyLight = new THREE.DirectionalLight(0xffffff, 1.85);
    keyLight.position.set(2.5, 4, 4);
    scene.add(keyLight);

    const gradData = new Uint8Array([105, 195, 255]);
    const gradMap = new THREE.DataTexture(gradData, 3, 1, THREE.RedFormat);
    gradMap.minFilter = THREE.NearestFilter;
    gradMap.magFilter = THREE.NearestFilter;
    gradMap.needsUpdate = true;

    const disposables: { dispose: () => void }[] = [gradMap];
    const track = <T extends { dispose: () => void }>(item: T): T => {
      disposables.push(item);
      return item;
    };

    const outlineMat = track(new THREE.MeshBasicMaterial({ color: 0x1e1b2e, side: THREE.BackSide }));
    const furMat = track(new THREE.MeshToonMaterial({ color: 0xfef9ef, gradientMap: gradMap }));
    const earInnerMat = track(new THREE.MeshToonMaterial({ color: 0xfda4af, gradientMap: gradMap }));
    const phoneMat = track(new THREE.MeshToonMaterial({ color: initialAccents.hover, gradientMap: gradMap }));
    const padMat = track(new THREE.MeshToonMaterial({ color: initialAccents.accent, gradientMap: gradMap }));
    const whiteMat = track(new THREE.MeshBasicMaterial({ color: 0xffffff }));
    const darkMat = track(new THREE.MeshBasicMaterial({ color: 0x1e1b2e }));
    const blushMat = track(new THREE.MeshBasicMaterial({ color: 0xfb7185 }));
    const pinkMat = track(new THREE.MeshBasicMaterial({ color: 0xf43f5e }));

    const addOutlined = (
      parent: THREE.Object3D,
      geo: THREE.BufferGeometry,
      mat: THREE.Material,
      outlineScale = 1.07
    ) => {
      const m = new THREE.Mesh(geo, mat);
      const o = new THREE.Mesh(geo, outlineMat);
      o.scale.setScalar(outlineScale);
      m.add(o);
      parent.add(m);
      return m;
    };

    const neko = new THREE.Group();
    scene.add(neko);

    // Sitting chibi body + paws
    const bodyGeo = track(new THREE.SphereGeometry(0.68, 28, 24));
    const pawGeo = track(new THREE.SphereGeometry(0.2, 18, 18));
    const body = addOutlined(neko, bodyGeo, furMat, 1.07);
    body.position.y = -0.52;
    body.scale.set(1.02, 0.92, 0.92);

    [-0.34, 0.34].forEach((px) => {
      const paw = addOutlined(neko, pawGeo, furMat, 1.12);
      paw.position.set(px, -0.96, 0.45);
      paw.scale.set(1, 0.75, 1.25);
    });

    // Swishing curved tail
    const tailGroup = new THREE.Group();
    tailGroup.position.set(0, -0.78, -0.55);
    neko.add(tailGroup);
    const tailGeo = track(new THREE.TorusGeometry(0.42, 0.11, 14, 28, Math.PI * 1.15));
    const tipGeo = track(new THREE.SphereGeometry(0.115, 14, 14));
    const tail = addOutlined(tailGroup, tailGeo, phoneMat, 1.12);
    tail.rotation.y = Math.PI / 2;
    tail.rotation.z = -0.3;
    tail.position.set(0, 0.25, -0.2);
    const tip = addOutlined(tailGroup, tipGeo, whiteMat, 1.15);
    tip.position.set(0, 0.63, -0.32);

    // Chibi Head + Ears + DJ Headphones
    const head = new THREE.Group();
    head.position.y = 0.36;
    neko.add(head);

    const headGeo = track(new THREE.SphereGeometry(0.9, 32, 28));
    const headMesh = addOutlined(head, headGeo, furMat, 1.055);
    headMesh.scale.set(1.08, 0.96, 0.95);

    const earGeo = track(new THREE.ConeGeometry(0.34, 0.62, 20));
    const innerEarGeo = track(new THREE.ConeGeometry(0.2, 0.38, 18));
    const makeEar = (side: -1 | 1) => {
      const ew = new THREE.Group();
      ew.position.set(side * 0.56, 0.72, 0.02);
      ew.rotation.z = -side * 0.36;
      addOutlined(ew, earGeo, furMat, 1.1);
      const inner = new THREE.Mesh(innerEarGeo, earInnerMat);
      inner.position.set(0, -0.04, 0.11);
      ew.add(inner);
      head.add(ew);
      return ew;
    };
    const leftEar = makeEar(-1);
    const rightEar = makeEar(1);

    const bandGeo = track(new THREE.TorusGeometry(0.98, 0.065, 14, 44, Math.PI));
    const cupGeo = track(new THREE.CylinderGeometry(0.26, 0.26, 0.16, 20));
    const band = addOutlined(head, bandGeo, phoneMat, 1.1);
    band.position.y = 0.04;
    [-1, 1].forEach((side) => {
      const cup = addOutlined(head, cupGeo, padMat, 1.1);
      cup.position.set(side * 0.98, 0.02, 0.04);
      cup.rotation.z = Math.PI / 2;
    });

    // Expressive Anime Face
    const face = new THREE.Group();
    face.position.set(0, -0.02, 0.82);
    head.add(face);

    const eyeGeo = track(new THREE.SphereGeometry(0.175, 20, 20));
    const pupilGeo = track(new THREE.SphereGeometry(0.12, 16, 16));
    const sparkleGeo = track(new THREE.SphereGeometry(0.046, 12, 12));
    const miniSparkleGeo = track(new THREE.SphereGeometry(0.025, 10, 10));
    const blushGeo = track(new THREE.SphereGeometry(0.11, 14, 12));
    const noseGeo = track(new THREE.SphereGeometry(0.055, 12, 12));
    const mouthGeo = track(new THREE.TorusGeometry(0.075, 0.022, 10, 18, Math.PI));

    const makeEye = (x: number) => {
      const eg = new THREE.Group();
      eg.position.set(x, 0.1, 0);

      const sclera = new THREE.Mesh(eyeGeo, whiteMat);
      sclera.scale.set(0.96, 1.14, 0.45);
      const scleraOut = new THREE.Mesh(eyeGeo, outlineMat);
      scleraOut.scale.set(1.06, 1.24, 0.5);

      const pupil = new THREE.Mesh(pupilGeo, darkMat);
      pupil.scale.set(0.95, 1.1, 0.5);
      pupil.position.set(0, -0.01, 0.06);

      const s1 = new THREE.Mesh(sparkleGeo, whiteMat);
      s1.position.set(0.045, 0.055, 0.1);
      const s2 = new THREE.Mesh(miniSparkleGeo, whiteMat);
      s2.position.set(-0.045, -0.045, 0.1);

      eg.add(sclera, scleraOut, pupil, s1, s2);
      face.add(eg);
      return eg;
    };

    const leftEye = makeEye(-0.34);
    const rightEye = makeEye(0.34);

    [-0.54, 0.54].forEach((bx) => {
      const b = new THREE.Mesh(blushGeo, blushMat);
      b.position.set(bx, -0.1, -0.03);
      b.scale.set(1.3, 0.7, 0.35);
      face.add(b);
    });

    const nose = new THREE.Mesh(noseGeo, pinkMat);
    nose.position.set(0, -0.03, 0.08);
    nose.scale.set(1.2, 0.85, 0.6);
    face.add(nose);

    [-0.072, 0.072].forEach((mx) => {
      const m = new THREE.Mesh(mouthGeo, darkMat);
      m.position.set(mx, -0.12, 0.07);
      m.rotation.z = Math.PI;
      face.add(m);
    });

    let rafId = 0;
    let isVisible = true;
    const clock = new THREE.Clock();

    const animate = () => {
      if (!isVisible || document.hidden) {
        rafId = 0;
        return;
      }
      const t = clock.getElapsedTime();
      const p = pointerRef.current;
      p.cx += (p.tx - p.cx) * 0.1;
      p.cy += (p.ty - p.cy) * 0.1;
      p.flipBoost *= 0.91;
      p.jumpBoost *= 0.89;

      if (!reducedMotion) {
        const bounce = Math.abs(Math.sin(t * 3.1));
        neko.position.y = bounce * 0.12 + p.jumpBoost * 0.42;
        neko.rotation.y = Math.sin(t * 1.1) * 0.2 + p.cx * 0.45 + p.flipBoost;

        head.rotation.z = Math.sin(t * 3.1) * 0.1;
        head.rotation.x = Math.sin(t * 6.2) * 0.04 + p.cy * 0.25;
        head.rotation.y = p.cx * 0.25;

        leftEar.rotation.z = 0.36 + Math.sin(t * 6.2) * 0.09;
        rightEar.rotation.z = -0.36 - Math.sin(t * 6.2 + 0.5) * 0.09;
        tailGroup.rotation.z = Math.sin(t * 4.2) * 0.42;

        const bp = t % 3.4;
        const blink = bp > 3.24 ? Math.max(0.08, Math.abs(Math.cos((bp - 3.24) * 20))) : 1;
        leftEye.scale.y = blink;
        rightEye.scale.y = blink;
      }

      renderer.render(scene, camera);
      if (!reducedMotion) {
        rafId = requestAnimationFrame(animate);
      }
    };

    const resumeRaf = () => {
      if (!reducedMotion && isVisible && !document.hidden && !rafId) {
        rafId = requestAnimationFrame(animate);
      }
    };

    const io = new IntersectionObserver(
      (entries) => {
        isVisible = entries[0]?.isIntersecting ?? true;
        resumeRaf();
      },
      { threshold: 0.05 }
    );
    io.observe(host);

    const onVisChange = () => resumeRaf();
    document.addEventListener('visibilitychange', onVisChange);

    animate();

    // Live-sync headphone & tail colors whenever data-theme or OS color-scheme changes
    const syncThemeColors = () => {
      const { accent, hover } = readThemeAccents();
      padMat.color.copy(accent);
      phoneMat.color.copy(hover);
      if (reducedMotion) renderer.render(scene, camera);
    };

    const themeObs = new MutationObserver(syncThemeColors);
    themeObs.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    mq.addEventListener?.('change', syncThemeColors);

    return () => {
      io.disconnect();
      document.removeEventListener('visibilitychange', onVisChange);
      themeObs.disconnect();
      mq.removeEventListener?.('change', syncThemeColors);
      cancelAnimationFrame(rafId);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      disposables.forEach((d) => d.dispose());
      renderer.dispose();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, [size]);

  return (
    <div className={`chronicle-3d-shell ${showBubble ? 'has-bubble' : ''}`}>
      {showBubble && (
        <div className="chronicle-speech-bubble" key={thinking ? 'thinking' : joke}>
          {thinking ? (
            <span className="thought-typing-dots" aria-label="Thinking">
              <span />
              <span />
              <span />
            </span>
          ) : (
            <span className="thought-cloud-text">{joke}</span>
          )}
          <span className="thought-dot dot-lg" aria-hidden="true" />
          <span className="thought-dot dot-sm" aria-hidden="true" />
        </div>
      )}
      <div
        ref={hostRef}
        className="chronicle-3d-wrap"
        style={{ width: size, height: size }}
        title="Tap for a new joke!"
        aria-hidden="true"
        onClick={(e) => {
          e.stopPropagation();
          pointerRef.current.flipBoost += Math.PI * 2;
          pointerRef.current.jumpBoost = 1;
          loadNewJoke();
        }}
        onMouseMove={(e) => {
          const rect = e.currentTarget.getBoundingClientRect();
          pointerRef.current.tx = ((e.clientX - rect.left) / rect.width - 0.5) * 2;
          pointerRef.current.ty = ((e.clientY - rect.top) / rect.height - 0.5) * 2;
        }}
        onMouseLeave={() => {
          pointerRef.current.tx = 0;
          pointerRef.current.ty = 0;
        }}
      >
        {webglFailed && (
          <svg viewBox="0 0 120 120" width={size * 0.72} height={size * 0.72} aria-hidden="true">
            <path d="M24 58 C24 30 96 30 96 58" fill="none" stroke="var(--accent-hover, #6366f1)" strokeWidth="7" strokeLinecap="round" />
            <rect x="16" y="52" width="12" height="22" rx="6" fill="var(--accent, #6366f1)" />
            <rect x="92" y="52" width="12" height="22" rx="6" fill="var(--accent, #6366f1)" />
            <polygon points="32,48 26,22 50,36" fill="#fef9ef" stroke="#1e1b2e" strokeWidth="3" strokeLinejoin="round" />
            <polygon points="88,48 94,22 70,36" fill="#fef9ef" stroke="#1e1b2e" strokeWidth="3" strokeLinejoin="round" />
            <circle cx="60" cy="66" r="30" fill="#fef9ef" stroke="#1e1b2e" strokeWidth="3" />
            <circle cx="48" cy="64" r="5" fill="#1e1b2e" />
            <circle cx="72" cy="64" r="5" fill="#1e1b2e" />
            <circle cx="46.5" cy="62" r="1.8" fill="#ffffff" />
            <circle cx="70.5" cy="62" r="1.8" fill="#ffffff" />
            <ellipse cx="40" cy="72" rx="5" ry="2.8" fill="#fb7185" opacity="0.7" />
            <ellipse cx="80" cy="72" rx="5" ry="2.8" fill="#fb7185" opacity="0.7" />
            <path d="M55 74 Q57.5 78 60 74 Q62.5 78 65 74" fill="none" stroke="#1e1b2e" strokeWidth="2.5" strokeLinecap="round" />
          </svg>
        )}
      </div>
    </div>
  );
}
