import { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';

/**
 * Real sculpted 3D GLB character (RobotExpressive.glb) with skeletal animations:
 * - Plays skeletal "Walking" clip while slowly crossing the top bar
 * - Cross-fades to skeletal "Sitting" clip (clamped) at the dead end on the header line
 * - Click to replay walk!
 */
export default function HeaderWalker3D() {
  const stageRef = useRef<HTMLDivElement>(null);
  const walkerRef = useRef<HTMLDivElement>(null);
  const canvasHostRef = useRef<HTMLDivElement>(null);
  const replayRef = useRef<(() => void) | null>(null);
  const [webglFailed, setWebglFailed] = useState(false);

  useEffect(() => {
    const stage = stageRef.current;
    const walker = walkerRef.current;
    const host = canvasHostRef.current;
    if (!stage || !walker || !host) return;

    const w = 76;
    const h = 68;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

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
    renderer.setSize(w, h);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    host.appendChild(renderer.domElement);

    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(34, w / h, 0.1, 100);
    camera.position.set(0, 1.35, 5.8);
    camera.lookAt(0, 0.9, 0);

    // Studio lighting for sculpted PBR GLB model
    scene.add(new THREE.HemisphereLight(0xffffff, 0x475569, 1.45));
    const keyLight = new THREE.DirectionalLight(0xffffff, 2.1);
    keyLight.position.set(3, 6, 4);
    scene.add(keyLight);

    const rimLight = new THREE.DirectionalLight(0x38bdf8, 0.9);
    rimLight.position.set(-3, 3, -3);
    scene.add(rimLight);

    let disposed = false;
    let rafId = 0;
    let running = false;
    let mixer: THREE.AnimationMixer | null = null;
    let model: THREE.Object3D | null = null;
    let walkAction: THREE.AnimationAction | null = null;
    let sitAction: THREE.AnimationAction | null = null;
    let hasSat = false;

    const walkDuration = 8.5;
    const settleDuration = walkDuration + 1.6;
    const clock = new THREE.Clock(false);

    const animate = () => {
      if (disposed || document.hidden) {
        running = false;
        return;
      }
      const dt = clock.getDelta();
      const elapsed = clock.elapsedTime;

      mixer?.update(dt);

      const maxTravel = Math.max(0, stage.clientWidth - w - 6);
      const progress = Math.min(1, elapsed / walkDuration);
      const eased = 1 - Math.pow(1 - progress, 1.15);
      walker.style.transform = `translateX(${Math.round(eased * maxTravel)}px)`;

      if (model) {
        if (progress < 1) {
          model.rotation.y = Math.PI / 2;
        } else {
          if (!hasSat) {
            hasSat = true;
            if (sitAction && walkAction) {
              walkAction.fadeOut(0.35);
              sitAction.reset().fadeIn(0.35).play();
            } else if (sitAction) {
              sitAction.play();
            }
          }
          model.rotation.y += (-0.3 - model.rotation.y) * 0.08;
        }
      }

      renderer.render(scene, camera);

      if (elapsed < settleDuration) {
        rafId = requestAnimationFrame(animate);
      } else {
        running = false;
      }
    };

    const startWalk = () => {
      if (disposed || !model || reducedMotion) return;
      cancelAnimationFrame(rafId);
      hasSat = false;
      sitAction?.stop();
      walkAction?.reset().setEffectiveWeight(1).play();
      model.rotation.y = Math.PI / 2;
      clock.start();
      if (!running) {
        running = true;
        rafId = requestAnimationFrame(animate);
      }
    };

    replayRef.current = startWalk;

    const onVisChange = () => {
      if (!document.hidden && !running && clock.running && clock.elapsedTime < settleDuration) {
        clock.getDelta();
        running = true;
        rafId = requestAnimationFrame(animate);
      }
    };
    document.addEventListener('visibilitychange', onVisChange);

    const loader = new GLTFLoader();
    loader.load(
      '/models/RobotExpressive.glb',
      (gltf) => {
        if (disposed) return;

        model = gltf.scene;
        const box = new THREE.Box3().setFromObject(model);
        const size = box.getSize(new THREE.Vector3());
        const scale = 2.35 / Math.max(size.y, 0.001);
        model.scale.setScalar(scale);

        box.setFromObject(model);
        const center = box.getCenter(new THREE.Vector3());
        model.position.x -= center.x;
        model.position.z -= center.z;
        model.position.y -= box.min.y;

        scene.add(model);

        mixer = new THREE.AnimationMixer(model);
        const walkClip = THREE.AnimationClip.findByName(gltf.animations, 'Walking');
        const sitClip =
          THREE.AnimationClip.findByName(gltf.animations, 'Sitting') ||
          THREE.AnimationClip.findByName(gltf.animations, 'Idle');

        if (walkClip) {
          walkAction = mixer.clipAction(walkClip);
          walkAction.timeScale = 0.85;
        }
        if (sitClip) {
          sitAction = mixer.clipAction(sitClip);
          sitAction.setLoop(THREE.LoopOnce, 1);
          sitAction.clampWhenFinished = true;
        }

        if (reducedMotion) {
          model.rotation.y = -0.3;
          sitAction?.play();
          mixer.update(1.5);
          const maxTravel = Math.max(0, stage.clientWidth - w - 6);
          walker.style.transform = `translateX(${Math.round(maxTravel)}px)`;
          renderer.render(scene, camera);
          return;
        }

        startWalk();
      },
      undefined,
      () => {
        /* ignore load error if offline */
      }
    );

    return () => {
      disposed = true;
      replayRef.current = null;
      document.removeEventListener('visibilitychange', onVisChange);
      renderer.domElement.removeEventListener('webglcontextlost', onContextLost);
      cancelAnimationFrame(rafId);
      mixer?.stopAllAction();
      model?.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const mesh = obj as THREE.Mesh;
          mesh.geometry?.dispose();
          const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
          mats.forEach((m) => m?.dispose());
        }
      });
      renderer.dispose();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
    };
  }, []);

  return (
    <div ref={stageRef} className="header-walker-stage">
      <div
        ref={walkerRef}
        className="header-walker-unit"
        title="Click to walk & sit again!"
        onClick={() => replayRef.current?.()}
      >
        <div ref={canvasHostRef} className="header-walker-canvas">
          {webglFailed && (
            <svg viewBox="0 0 64 64" width="44" height="44" style={{ display: 'block', margin: '12px auto 0' }} aria-hidden="true">
              <line x1="32" y1="8" x2="32" y2="16" stroke="var(--accent, #6366f1)" strokeWidth="3" strokeLinecap="round" />
              <circle cx="32" cy="7" r="3.5" fill="var(--accent, #6366f1)" />
              <rect x="16" y="16" width="32" height="24" rx="7" fill="#e2e8f0" stroke="#1e293b" strokeWidth="2.5" />
              <circle cx="25" cy="27" r="3" fill="#0ea5e9" />
              <circle cx="39" cy="27" r="3" fill="#0ea5e9" />
              <rect x="24" y="33" width="16" height="3" rx="1.5" fill="#1e293b" />
              <rect x="20" y="42" width="24" height="14" rx="5" fill="#cbd5e1" stroke="#1e293b" strokeWidth="2.5" />
            </svg>
          )}
        </div>
      </div>
    </div>
  );
}
