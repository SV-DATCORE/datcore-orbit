import { useCallback, useEffect, useRef, useState } from "react";
import {
  Download,
  Eye,
  Pause,
  Play,
  RotateCcw,
  Sparkles,
  Volume2,
  VolumeX,
} from "lucide-react";
import { APP_ICON_URL } from "../engine/ThemeEngine";

/**
 * Total video duration: 15.0 seconds at 60 FPS (900 frames).
 * Resolution: 1080 x 1920 (TikTok 9:16 Vertical format).
 */
const DURATION = 15.0;
const FPS = 60;
const TOTAL_FRAMES = Math.round(DURATION * FPS);
const WIDTH = 1080;
const HEIGHT = 1920;

// Easing functions matching Apple HIG
function easeOutCubic(x: number): number {
  return 1 - Math.pow(1 - Math.max(0, Math.min(1, x)), 3);
}

function easeOutExpo(x: number): number {
  return x >= 1 ? 1 : 1 - Math.pow(2, -10 * x);
}

function spring(t: number, damping = 12, frequency = 8): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return 1 - Math.exp(-damping * t) * Math.cos(frequency * t * Math.PI);
}

export function MotionVideoStudio() {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [showSafeZones, setShowSafeZones] = useState(true);
  const [audioEnabled, setAudioEnabled] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [recordProgress, setRecordProgress] = useState(0);
  const [playbackSpeed, setPlaybackSpeed] = useState(1);

  const animFrameRef = useRef<number | null>(null);
  const lastTimeRef = useRef<number | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);

  // Initialize or resume Web Audio API
  const initAudio = useCallback(() => {
    if (!audioCtxRef.current) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      audioCtxRef.current = new AudioCtx();
    }
    if (audioCtxRef.current.state === "suspended") {
      void audioCtxRef.current.resume();
    }
  }, []);

  // Audio synthesis triggers matching key moments
  const playSoundAtTime = useCallback(
    (t: number) => {
      if (!audioEnabled || !audioCtxRef.current) return;
      const ctx = audioCtxRef.current;
      const now = ctx.currentTime;

      // 0.7s Snap sound (Sub-bass drop + glass click)
      if (Math.abs(t - 0.7) < 0.03) {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = "sine";
        osc.frequency.setValueAtTime(110, now);
        osc.frequency.exponentialRampToValueAtTime(32, now + 0.35);

        gain.gain.setValueAtTime(0.7, now);
        gain.gain.exponentialRampToValueAtTime(0.001, now + 0.4);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.4);

        // High glass snap transient
        const snapOsc = ctx.createOscillator();
        const snapGain = ctx.createGain();
        snapOsc.type = "triangle";
        snapOsc.frequency.setValueAtTime(3200, now);
        snapOsc.frequency.exponentialRampToValueAtTime(400, now + 0.08);

        snapGain.gain.setValueAtTime(0.35, now);
        snapGain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);

        snapOsc.connect(snapGain);
        snapGain.connect(ctx.destination);
        snapOsc.start(now);
        snapOsc.stop(now + 0.09);
      }

      // 116 BPM Kick pulse at 2.4s, 3.43s, 4.46s, 5.5s, 6.5s, 7.55s, 8.58s, 9.6s, 10.65s, 11.68s, 12.72s
      const beatInterval = 60 / 116; // ~0.517s
      if (t >= 2.2 && t <= 13.5) {
        const beatOffset = (t - 2.2) % beatInterval;
        if (beatOffset < 0.02) {
          const kick = ctx.createOscillator();
          const kickGain = ctx.createGain();
          kick.type = "sine";
          kick.frequency.setValueAtTime(95, now);
          kick.frequency.exponentialRampToValueAtTime(40, now + 0.15);

          kickGain.gain.setValueAtTime(0.5, now);
          kickGain.gain.exponentialRampToValueAtTime(0.001, now + 0.2);

          kick.connect(kickGain);
          kickGain.connect(ctx.destination);
          kick.start(now);
          kick.stop(now + 0.2);
        }
      }
    },
    [audioEnabled],
  );

  // Render a specific frame at time `t` onto the canvas
  const renderFrame = useCallback((ctx: CanvasRenderingContext2D, t: number) => {
    ctx.save();
    ctx.clearRect(0, 0, WIDTH, HEIGHT);

    // ==========================================
    // SCENE 1 (0.0s to 2.2s): Before & Snap
    // ==========================================
    if (t < 2.2) {
      const snapProgress = Math.max(0, Math.min(1, (t - 0.7) / 0.8));
      const springSnap = spring(snapProgress, 14, 7);

      // Windows 11 wallpaper background
      const grad = ctx.createLinearGradient(0, 0, WIDTH, HEIGHT);
      if (t < 0.7) {
        grad.addColorStop(0, "#194a8d");
        grad.addColorStop(0.5, "#2563eb");
        grad.addColorStop(1, "#0f172a");
        ctx.fillStyle = grad;
        ctx.fillRect(0, 0, WIDTH, HEIGHT);

        // Windows 11 default centered taskbar
        const barY = HEIGHT - 180;
        ctx.fillStyle = "rgba(24, 28, 36, 0.94)";
        ctx.fillRect(0, barY, WIDTH, 180);

        // Taskbar border top
        ctx.fillStyle = "rgba(255, 255, 255, 0.08)";
        ctx.fillRect(0, barY, WIDTH, 2);

        // Windows 11 default icons (blue logo + app squares)
        const centerX = WIDTH / 2;
        const iconY = barY + 50;

        // Windows logo (4 blue squares)
        ctx.fillStyle = "#0078d4";
        ctx.fillRect(centerX - 160, iconY, 18, 18);
        ctx.fillRect(centerX - 138, iconY, 18, 18);
        ctx.fillRect(centerX - 160, iconY + 22, 18, 18);
        ctx.fillRect(centerX - 138, iconY + 22, 18, 18);

        // App placeholders
        const apps = ["#0078d4", "#f59e0b", "#10b981", "#8b5cf6", "#ec4899", "#64748b"];
        apps.forEach((c, idx) => {
          ctx.fillStyle = c;
          ctx.beginPath();
          ctx.roundRect(centerX - 90 + idx * 55, iconY, 40, 40, 8);
          ctx.fill();
        });

        // "Before" label
        ctx.fillStyle = "rgba(255, 255, 255, 0.45)";
        ctx.font = "600 36px 'Inter', -apple-system, sans-serif";
        ctx.textAlign = "center";
        ctx.fillText("Windows 11 par défaut", WIDTH / 2, barY - 40);
      } else {
        // Post-snap transition: Dark cosmic background fades in
        const darkGrad = ctx.createRadialGradient(WIDTH / 2, HEIGHT / 2, 100, WIDTH / 2, HEIGHT / 2, 1200);
        darkGrad.addColorStop(0, "#0e111a");
        darkGrad.addColorStop(0.6, "#07080c");
        darkGrad.addColorStop(1, "#020305");
        ctx.fillStyle = darkGrad;
        ctx.fillRect(0, 0, WIDTH, HEIGHT);

        // Shatter shockwave
        const shockRadius = easeOutExpo(snapProgress) * 900;
        ctx.save();
        ctx.beginPath();
        ctx.arc(WIDTH / 2, HEIGHT - 300, shockRadius, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(0, 242, 254, ${Math.max(0, 0.4 - snapProgress * 0.4)})`;
        ctx.lineWidth = 12 * (1 - snapProgress);
        ctx.stroke();
        ctx.restore();

        // Old taskbar dropping away
        const dropY = HEIGHT - 180 + snapProgress * 400;
        ctx.fillStyle = `rgba(24, 28, 36, ${Math.max(0, 0.94 - snapProgress * 1.5)})`;
        ctx.fillRect(0, dropY, WIDTH, 180);

        // Text: POV: Tu as supprimé la barre des tâches Windows 11
        const textAlpha = easeOutCubic(Math.min(1, (t - 0.9) / 0.5));
        const textY = 480 + (1 - textAlpha) * 40;

        ctx.save();
        ctx.fillStyle = `rgba(255, 255, 255, ${textAlpha})`;
        ctx.font = "700 58px 'Inter', -apple-system, sans-serif";
        ctx.textAlign = "center";
        ctx.letterSpacing = "-1.5px";
        ctx.shadowColor = "rgba(0, 0, 0, 0.8)";
        ctx.shadowBlur = 30;
        ctx.fillText("POV : Tu as supprimé la barre", WIDTH / 2, textY);
        ctx.fillText("des tâches Windows 11.", WIDTH / 2, textY + 75);

        // Subtitle badge
        ctx.font = "500 32px 'Inter', -apple-system, sans-serif";
        ctx.fillStyle = `rgba(0, 242, 254, ${textAlpha * 0.9})`;
        ctx.letterSpacing = "2px";
        ctx.fillText("BIENVENUE DANS LE FUTUR", WIDTH / 2, textY + 160);
        ctx.restore();

        // Orbit dock rising from bottom with spring
        const dockY = HEIGHT - 320 + (1 - springSnap) * 500;
        drawDockCapsule(ctx, WIDTH / 2, dockY, 820, 120, 60, t, 1.0, 0);
      }
    }

    // ==========================================
    // SCENE 2 (2.2s to 6.5s): Macro Liquid Glass
    // ==========================================
    if (t >= 2.2 && t < 6.5) {
      // Dark studio background with subtle ambient glow
      const darkGrad = ctx.createRadialGradient(WIDTH / 2, HEIGHT / 2, 50, WIDTH / 2, HEIGHT / 2, 1100);
      darkGrad.addColorStop(0, "#0f131f");
      darkGrad.addColorStop(0.5, "#06070a");
      darkGrad.addColorStop(1, "#020304");
      ctx.fillStyle = darkGrad;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);

      // Macro camera movement (slow push-in and perspective tilt)
      const sceneProgress = (t - 2.2) / 4.3;
      const zoom = 1.6 + sceneProgress * 0.35;
      const panY = HEIGHT / 2 + 100 - sceneProgress * 60;

      ctx.save();
      ctx.translate(WIDTH / 2, panY);
      ctx.scale(zoom, zoom);

      // Draw the extreme close-up of the Liquid Glass pill with physical refraction
      drawDockCapsule(ctx, 0, 0, 960, 140, 70, t, 1.0, 0.3);

      // Prismatic chromatic aberration highlight line
      const sheenPos = (sceneProgress * 3.5) % 1;
      const sheenX = -450 + sheenPos * 900;
      const sheenGrad = ctx.createLinearGradient(sheenX - 60, -70, sheenX + 60, -70);
      sheenGrad.addColorStop(0, "rgba(255, 60, 60, 0)");
      sheenGrad.addColorStop(0.3, "rgba(255, 60, 60, 0.4)");
      sheenGrad.addColorStop(0.5, "rgba(255, 255, 255, 0.95)");
      sheenGrad.addColorStop(0.7, "rgba(0, 180, 255, 0.4)");
      sheenGrad.addColorStop(1, "rgba(0, 180, 255, 0)");

      ctx.fillStyle = sheenGrad;
      ctx.fillRect(sheenX - 80, -70, 160, 6);
      ctx.restore();

      // Kinetic Typography for Scene 2
      const textStage = (t - 2.2) / 4.3;
      ctx.save();
      ctx.textAlign = "center";
      ctx.shadowColor = "rgba(0, 0, 0, 0.9)";
      ctx.shadowBlur = 35;

      if (textStage < 0.5) {
        const a1 = easeOutCubic(Math.min(1, textStage * 4));
        ctx.fillStyle = `rgba(255, 255, 255, ${a1})`;
        ctx.font = "800 66px 'Inter', -apple-system, sans-serif";
        ctx.letterSpacing = "-1.8px";
        ctx.fillText("Liquid Glass.", WIDTH / 2, 420);

        ctx.font = "500 36px 'Inter', -apple-system, sans-serif";
        ctx.fillStyle = `rgba(214, 216, 222, ${a1 * 0.9})`;
        ctx.letterSpacing = "-0.5px";
        ctx.fillText("Réfraction physique biseau 18px.", WIDTH / 2, 485);
      } else {
        const a2 = easeOutCubic(Math.min(1, (textStage - 0.5) * 4));
        ctx.fillStyle = `rgba(255, 255, 255, ${a2})`;
        ctx.font = "800 66px 'Inter', -apple-system, sans-serif";
        ctx.letterSpacing = "-1.8px";
        ctx.fillText("Dispersion chromatique.", WIDTH / 2, 420);

        ctx.font = "500 36px 'Inter', -apple-system, sans-serif";
        ctx.fillStyle = `rgba(0, 242, 254, ${a2 * 0.95})`;
        ctx.letterSpacing = "0.5px";
        ctx.fillText("Temps réel à 120 FPS.", WIDTH / 2, 485);
      }
      ctx.restore();
    }

    // ==========================================
    // SCENE 3 (6.5s to 10.0s): Magnification 120 FPS & Features
    // ==========================================
    if (t >= 6.5 && t < 10.0) {
      const darkGrad = ctx.createRadialGradient(WIDTH / 2, HEIGHT / 2, 100, WIDTH / 2, HEIGHT / 2, 1100);
      darkGrad.addColorStop(0, "#0c0f18");
      darkGrad.addColorStop(0.6, "#050609");
      darkGrad.addColorStop(1, "#020204");
      ctx.fillStyle = darkGrad;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);

      // Kinetic Typography
      const t3 = (t - 6.5) / 3.5;
      const alpha3 = easeOutCubic(Math.min(1, t3 * 3));
      ctx.save();
      ctx.textAlign = "center";
      ctx.fillStyle = `rgba(255, 255, 255, ${alpha3})`;
      ctx.font = "800 62px 'Inter', -apple-system, sans-serif";
      ctx.letterSpacing = "-1.5px";
      ctx.shadowColor = "rgba(0, 0, 0, 0.8)";
      ctx.shadowBlur = 30;
      ctx.fillText("Magnification fluide 120 FPS.", WIDTH / 2, 380);

      ctx.font = "500 34px 'Inter', -apple-system, sans-serif";
      ctx.fillStyle = `rgba(180, 185, 196, ${alpha3})`;
      ctx.letterSpacing = "-0.5px";
      ctx.fillText("Mixeur audio WASAPI & Widgets IA natifs.", WIDTH / 2, 445);
      ctx.restore();

      // Center floating dock with live virtual cursor gliding across
      const cursorProgress = ((t - 6.5) * 0.45) % 1;
      const cursorX = WIDTH / 2 - 320 + cursorProgress * 640;
      const dockCenterY = HEIGHT / 2 + 120;

      drawDockWithWidgets(ctx, WIDTH / 2, dockCenterY, cursorX, t);

      // Draw virtual sleek Apple cursor
      ctx.save();
      ctx.translate(cursorX, dockCenterY - 30);
      ctx.fillStyle = "#ffffff";
      ctx.shadowColor = "rgba(0, 0, 0, 0.5)";
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(18, 18);
      ctx.lineTo(8, 20);
      ctx.lineTo(4, 30);
      ctx.lineTo(-2, 28);
      ctx.lineTo(2, 18);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    // ==========================================
    // SCENE 4 (10.0s to 12.8s): The Comment Magnet (Windows > Mac)
    // ==========================================
    if (t >= 10.0 && t < 12.8) {
      // Ambient dark background
      const darkGrad = ctx.createRadialGradient(WIDTH / 2, HEIGHT / 2, 100, WIDTH / 2, HEIGHT / 2, 1100);
      darkGrad.addColorStop(0, "#101422");
      darkGrad.addColorStop(0.5, "#06070a");
      darkGrad.addColorStop(1, "#010203");
      ctx.fillStyle = darkGrad;
      ctx.fillRect(0, 0, WIDTH, HEIGHT);

      // Wide angle setup view
      const t4 = (t - 10.0) / 2.8;
      const zoomOut = 1.05 - t4 * 0.05;

      ctx.save();
      ctx.translate(WIDTH / 2, HEIGHT / 2);
      ctx.scale(zoomOut, zoomOut);

      // Monitor frame mock with ultra-clean desktop
      ctx.fillStyle = "rgba(255, 255, 255, 0.03)";
      ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.roundRect(-460, -420, 920, 840, 24);
      ctx.fill();
      ctx.stroke();

      // Clean wallpaper art inside monitor
      const wallGrad = ctx.createLinearGradient(-460, -420, 460, 420);
      wallGrad.addColorStop(0, "#080c14");
      wallGrad.addColorStop(0.5, "#0f172a");
      wallGrad.addColorStop(1, "#020617");
      ctx.fillStyle = wallGrad;
      ctx.beginPath();
      ctx.roundRect(-458, -418, 916, 836, 22);
      ctx.fill();

      // Dock in lévitation inside mock screen
      drawDockCapsule(ctx, 0, 310, 680, 96, 48, t, 0.9, 0);
      ctx.restore();

      // Viral text punchline
      const textAlpha4 = easeOutCubic(Math.min(1, t4 * 3.5));
      ctx.save();
      ctx.textAlign = "center";
      ctx.fillStyle = `rgba(255, 255, 255, ${textAlpha4})`;
      ctx.font = "800 60px 'Inter', -apple-system, sans-serif";
      ctx.letterSpacing = "-1.5px";
      ctx.shadowColor = "rgba(0, 0, 0, 0.9)";
      ctx.shadowBlur = 30;
      ctx.fillText("Windows n'a plus rien", WIDTH / 2, 420);
      ctx.fillText("à envier à Mac.", WIDTH / 2, 495);

      // Glowing underline
      ctx.strokeStyle = `rgba(0, 242, 254, ${textAlpha4 * 0.8})`;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(WIDTH / 2 - 200, 535);
      ctx.lineTo(WIDTH / 2 + 200, 535);
      ctx.stroke();
      ctx.restore();
    }

    // ==========================================
    // SCENE 5 (12.8s to 15.0s): Logo & CTA
    // ==========================================
    if (t >= 12.8) {
      // Cosmic void background
      ctx.fillStyle = "#020305";
      ctx.fillRect(0, 0, WIDTH, HEIGHT);

      const t5 = (t - 12.8) / 2.2;
      const springLogo = spring(Math.min(1, t5 * 2.2), 12, 6);

      // Radial halo behind logo
      const haloGrad = ctx.createRadialGradient(WIDTH / 2, 780, 20, WIDTH / 2, 780, 480);
      haloGrad.addColorStop(0, "rgba(0, 242, 254, 0.22)");
      haloGrad.addColorStop(0.5, "rgba(37, 99, 235, 0.08)");
      haloGrad.addColorStop(1, "rgba(0, 0, 0, 0)");
      ctx.fillStyle = haloGrad;
      ctx.fillRect(0, 300, WIDTH, 900);

      // Official Orbit Icon
      ctx.save();
      ctx.translate(WIDTH / 2, 760);
      const scaleLogo = 0.8 + springLogo * 0.2;
      ctx.scale(scaleLogo, scaleLogo);

      // Icon Glass Tile
      drawOrbitIcon(ctx, 0, 0, 260, t5);
      ctx.restore();

      // Brand Typography
      const textAlpha5 = easeOutCubic(Math.min(1, t5 * 2.5));
      ctx.save();
      ctx.textAlign = "center";
      ctx.fillStyle = `rgba(255, 255, 255, ${textAlpha5})`;
      ctx.font = "800 82px 'Inter', -apple-system, sans-serif";
      ctx.letterSpacing = "-2px";
      ctx.shadowColor = "rgba(0, 0, 0, 0.9)";
      ctx.shadowBlur = 30;
      ctx.fillText("Orbit", WIDTH / 2, 1070);

      ctx.font = "500 38px 'Inter', -apple-system, sans-serif";
      ctx.fillStyle = `rgba(214, 216, 222, ${textAlpha5 * 0.9})`;
      ctx.letterSpacing = "-0.5px";
      ctx.fillText("L'art du verre sur Windows.", WIDTH / 2, 1140);

      // Call-to-action badges
      const badgeY = 1270;
      ctx.fillStyle = "rgba(255, 255, 255, 0.06)";
      ctx.strokeStyle = "rgba(255, 255, 255, 0.18)";
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(WIDTH / 2 - 280, badgeY, 560, 80, 40);
      ctx.fill();
      ctx.stroke();

      ctx.font = "600 32px 'Inter', -apple-system, sans-serif";
      ctx.fillStyle = `rgba(255, 255, 255, ${textAlpha5})`;
      ctx.letterSpacing = "0.5px";
      ctx.fillText("100% Gratuit & Open Source", WIDTH / 2, badgeY + 52);

      // Link in bio
      ctx.font = "700 30px 'Inter', -apple-system, sans-serif";
      ctx.fillStyle = `rgba(0, 242, 254, ${textAlpha5})`;
      ctx.letterSpacing = "1.5px";
      ctx.fillText("LIEN EN BIO", WIDTH / 2, 1420);
      ctx.restore();
    }

    // ==========================================
    // TIKTOK SAFE ZONES OVERLAY
    // ==========================================
    if (showSafeZones) {
      drawTikTokSafeZones(ctx);
    }

    ctx.restore();
  }, [showSafeZones]);

  // Main animation ticker
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    if (isPlaying) {
      const tick = (now: number) => {
        if (lastTimeRef.current === null) lastTimeRef.current = now;
        const delta = (now - lastTimeRef.current) / 1000;
        lastTimeRef.current = now;

        setCurrentTime((prev) => {
          const next = prev + delta * playbackSpeed;
          if (next >= DURATION) {
            setIsPlaying(false);
            return 0;
          }
          playSoundAtTime(next);
          return next;
        });

        animFrameRef.current = requestAnimationFrame(tick);
      };
      animFrameRef.current = requestAnimationFrame(tick);
    } else {
      lastTimeRef.current = null;
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    }

    return () => {
      if (animFrameRef.current) cancelAnimationFrame(animFrameRef.current);
    };
  }, [isPlaying, playbackSpeed, playSoundAtTime]);

  // Render on time update
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    renderFrame(ctx, currentTime);
  }, [currentTime, renderFrame]);

  // Video recording export function
  const handleExport = async () => {
    const canvas = canvasRef.current;
    if (!canvas || isRecording) return;

    setIsRecording(true);
    setIsPlaying(false);
    setRecordProgress(0);

    const stream = canvas.captureStream(60);
    const mimeType = MediaRecorder.isTypeSupported("video/mp4;codecs=avc1")
      ? "video/mp4;codecs=avc1"
      : MediaRecorder.isTypeSupported("video/webm;codecs=vp9")
        ? "video/webm;codecs=vp9"
        : "video/webm";

    const recorder = new MediaRecorder(stream, {
      mimeType,
      videoBitsPerSecond: 25_000_000, // 25 Mbps high-fidelity 4K bitrate
    });

    const chunks: Blob[] = [];
    recorder.ondataavailable = (e) => {
      if (e.data.size > 0) chunks.push(e.data);
    };

    recorder.onstop = () => {
      const blob = new Blob(chunks, { type: mimeType });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `Orbit-TikTok-Apple-Ad-${Date.now()}.${mimeType.includes("mp4") ? "mp4" : "webm"}`;
      a.click();
      URL.revokeObjectURL(url);
      setIsRecording(false);
      setRecordProgress(0);
    };

    recorder.start();

    // Render frame by frame deterministically for 100% smooth 60 FPS
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const frameStep = 1 / FPS;
    for (let f = 0; f <= TOTAL_FRAMES; f++) {
      const t = f * frameStep;
      renderFrame(ctx, t);
      setRecordProgress(Math.round((f / TOTAL_FRAMES) * 100));
      // Give browser time to process the frame
      await new Promise((resolve) => setTimeout(resolve, 12));
    }

    recorder.stop();
  };

  return (
    <div className="flex h-screen w-screen flex-col bg-[#07090e] font-sans text-white select-none overflow-hidden">
      {/* Studio Header */}
      <header className="flex h-16 shrink-0 items-center justify-between border-b border-white/10 bg-[#0b0e17] px-6">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400 to-blue-600 shadow-lg shadow-cyan-500/20">
            <Sparkles className="h-5 w-5 text-black" />
          </div>
          <div>
            <h1 className="text-sm font-semibold tracking-tight">Orbit Motion Studio</h1>
            <p className="text-[11px] text-white/50">TikTok 15s Product Reveal · 1080×1920 @ 60 FPS</p>
          </div>
        </div>

        <div className="flex items-center gap-3">
          <button
            onClick={() => setShowSafeZones(!showSafeZones)}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              showSafeZones
                ? "border-cyan-500/40 bg-cyan-500/10 text-cyan-300"
                : "border-white/10 bg-white/5 text-white/60 hover:bg-white/10"
            }`}
          >
            <Eye className="h-3.5 w-3.5" />
            Safe Zones TikTok
          </button>

          <button
            onClick={() => {
              initAudio();
              setAudioEnabled(!audioEnabled);
            }}
            className={`flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-medium transition ${
              audioEnabled
                ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-300"
                : "border-white/10 bg-white/5 text-white/60 hover:bg-white/10"
            }`}
          >
            {audioEnabled ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
            {audioEnabled ? "Audio Activé" : "Son Coupé"}
          </button>

          <button
            onClick={handleExport}
            disabled={isRecording}
            className="flex items-center gap-2 rounded-xl bg-gradient-to-r from-cyan-400 to-blue-500 px-4 py-2 text-xs font-bold text-black shadow-lg shadow-cyan-500/25 transition hover:brightness-110 disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            {isRecording ? `Exportation (${recordProgress}%)` : "Exporter la Vidéo (4K/9:16)"}
          </button>
        </div>
      </header>

      {/* Main Studio Viewport */}
      <div className="relative flex flex-1 items-center justify-center p-6 bg-gradient-to-b from-[#0a0d14] to-[#040608]">
        {/* Phone Frame Emulator */}
        <div className="relative flex aspect-[9/16] h-full max-h-[82vh] items-center justify-center rounded-[42px] border-[10px] border-[#1d222e] bg-black p-1 shadow-2xl shadow-cyan-950/20 ring-1 ring-white/15">
          <canvas
            ref={canvasRef}
            width={WIDTH}
            height={HEIGHT}
            className="h-full w-full rounded-[32px] object-contain"
          />

          {/* Dynamic Island Notch */}
          <div className="pointer-events-none absolute top-3 h-5 w-24 rounded-full bg-black/90 shadow-sm" />
        </div>
      </div>

      {/* Timeline & Playback Control Bar */}
      <footer className="flex h-24 shrink-0 flex-col justify-center border-t border-white/10 bg-[#090b12] px-8">
        {/* Scrub Slider */}
        <div className="flex items-center gap-4">
          <span className="w-16 font-mono text-xs text-white/70">
            {currentTime.toFixed(2)}s
          </span>

          <input
            type="range"
            min={0}
            max={DURATION}
            step={0.01}
            value={currentTime}
            onChange={(e) => {
              setCurrentTime(parseFloat(e.target.value));
              if (isPlaying) setIsPlaying(false);
            }}
            className="h-1.5 flex-1 cursor-pointer appearance-none rounded-lg bg-white/20 accent-cyan-400 transition"
          />

          <span className="w-16 font-mono text-xs text-white/40">
            {DURATION.toFixed(2)}s
          </span>
        </div>

        {/* Buttons & Speed */}
        <div className="mt-2 flex items-center justify-between">
          <div className="flex items-center gap-3">
            <button
              onClick={() => {
                initAudio();
                setIsPlaying(!isPlaying);
              }}
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/10 transition hover:bg-white/20"
            >
              {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4 ms-0.5" />}
            </button>

            <button
              onClick={() => {
                setCurrentTime(0);
                setIsPlaying(false);
              }}
              className="flex h-9 w-9 items-center justify-center rounded-lg bg-white/5 text-white/70 transition hover:bg-white/15"
            >
              <RotateCcw className="h-4 w-4" />
            </button>

            <div className="h-4 w-[1px] bg-white/10 mx-1" />

            {/* Speed selectors */}
            {[0.5, 1, 2].map((s) => (
              <button
                key={s}
                onClick={() => setPlaybackSpeed(s)}
                className={`rounded px-2.5 py-1 text-[11px] font-mono font-medium transition ${
                  playbackSpeed === s ? "bg-cyan-500/20 text-cyan-300" : "text-white/40 hover:text-white/80"
                }`}
              >
                {s}x
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2 text-xs text-white/40">
            <span>Frame {Math.round(currentTime * FPS)} / {TOTAL_FRAMES}</span>
            <span>·</span>
            <span>60 FPS</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

// ==========================================
// DRAWING HELPERS (Physical Shaders in Canvas)
// ==========================================

function drawDockCapsule(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  w: number,
  h: number,
  r: number,
  _t: number,
  opacity: number,
  bulgeAmount: number,
) {
  ctx.save();
  ctx.translate(cx, cy);

  const x = -w / 2;
  const y = -h / 2;

  // Drop shadow
  ctx.shadowColor = "rgba(0, 0, 0, 0.75)";
  ctx.shadowBlur = 45;
  ctx.shadowOffsetY = 18;

  // Liquid glass body gradient
  const glassGrad = ctx.createLinearGradient(0, y, 0, y + h);
  glassGrad.addColorStop(0, `rgba(45, 52, 68, ${0.45 * opacity})`);
  glassGrad.addColorStop(0.5, `rgba(20, 24, 34, ${0.72 * opacity})`);
  glassGrad.addColorStop(1, `rgba(12, 14, 20, ${0.85 * opacity})`);

  ctx.fillStyle = glassGrad;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.fill();

  // Reset shadow for crisp inner elements
  ctx.shadowColor = "transparent";

  // 18px Convex bevel meniscus simulation
  const bevelGrad = ctx.createLinearGradient(0, y, 0, y + h);
  bevelGrad.addColorStop(0, `rgba(255, 255, 255, ${0.4 * opacity})`);
  bevelGrad.addColorStop(0.18, `rgba(255, 255, 255, ${0.08 * opacity})`);
  bevelGrad.addColorStop(0.82, `rgba(0, 0, 0, ${0.2 * opacity})`);
  bevelGrad.addColorStop(1, `rgba(255, 255, 255, ${0.15 * opacity})`);

  ctx.strokeStyle = bevelGrad;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.roundRect(x, y, w, h, r);
  ctx.stroke();

  // Crisp 1px outer sheen rim
  ctx.strokeStyle = `rgba(255, 255, 255, ${0.25 * opacity})`;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.roundRect(x + 1, y + 1, w - 2, h - 2, r - 1);
  ctx.stroke();

  // Liquid droplet swell on hover
  if (bulgeAmount > 0) {
    ctx.save();
    ctx.beginPath();
    ctx.ellipse(0, y, 70, 16 * bulgeAmount, 0, 0, Math.PI * 2);
    ctx.fillStyle = `rgba(0, 242, 254, ${0.25 * bulgeAmount * opacity})`;
    ctx.fill();
    ctx.restore();
  }

  ctx.restore();
}

function drawDockWithWidgets(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  cursorX: number,
  t: number,
) {
  const w = 920;
  const h = 130;
  drawDockCapsule(ctx, cx, cy, w, h, 65, t, 1.0, 0.4);

  // Items inside dock (Apps + AI Widgets + Volume)
  const items = [
    { type: "app", color: "#0078d4", label: "Explorer" },
    { type: "app", color: "#10b981", label: "Terminal" },
    { type: "app", color: "#8b5cf6", label: "VS Code" },
    { type: "ai", color: "#d97706", label: "Claude Opus", percent: 78 },
    { type: "ai", color: "#3b82f6", label: "Gemini Pro", percent: 45 },
    { type: "mixer", color: "#ec4899", label: "WASAPI" },
    { type: "app", color: "#1db954", label: "Spotify" },
  ];

  const totalItems = items.length;
  const spacing = 110;
  const startX = cx - ((totalItems - 1) * spacing) / 2;

  items.forEach((item, idx) => {
    const itemX = startX + idx * spacing;
    const itemY = cy;

    // Magnification formula: Gaussian curve centered on cursor
    const dist = Math.abs(cursorX - itemX);
    const magFactor = Math.exp(-Math.pow(dist / 120, 2));
    const scale = 1.0 + magFactor * 0.65; // scales up to 1.65x
    const dy = -magFactor * 26; // lifts up slightly

    ctx.save();
    ctx.translate(itemX, itemY + dy);
    ctx.scale(scale, scale);

    if (item.type === "app") {
      // Rounded glass tile
      ctx.fillStyle = item.color;
      ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
      ctx.shadowBlur = 15;
      ctx.beginPath();
      ctx.roundRect(-28, -28, 56, 56, 16);
      ctx.fill();

      // Top gloss reflection
      const gloss = ctx.createLinearGradient(0, -28, 0, 0);
      gloss.addColorStop(0, "rgba(255, 255, 255, 0.4)");
      gloss.addColorStop(1, "rgba(255, 255, 255, 0)");
      ctx.fillStyle = gloss;
      ctx.beginPath();
      ctx.roundRect(-28, -28, 56, 28, [16, 16, 0, 0]);
      ctx.fill();
    } else if (item.type === "ai") {
      // Circular AI token gauge
      ctx.fillStyle = "rgba(20, 24, 36, 0.9)";
      ctx.beginPath();
      ctx.arc(0, 0, 30, 0, Math.PI * 2);
      ctx.fill();

      // Outer progress ring
      ctx.lineWidth = 5;
      ctx.strokeStyle = "rgba(255, 255, 255, 0.1)";
      ctx.beginPath();
      ctx.arc(0, 0, 26, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = item.color;
      ctx.lineCap = "round";
      ctx.beginPath();
      const endAngle = -Math.PI / 2 + ((item.percent ?? 50) / 100) * (Math.PI * 2);
      ctx.arc(0, 0, 26, -Math.PI / 2, endAngle);
      ctx.stroke();

      // Center text
      ctx.fillStyle = "#ffffff";
      ctx.font = "700 14px 'Inter', sans-serif";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(`${item.percent}%`, 0, 0);
    } else if (item.type === "mixer") {
      // WASAPI volume equalizer bars
      ctx.fillStyle = "rgba(20, 24, 36, 0.9)";
      ctx.beginPath();
      ctx.roundRect(-30, -30, 60, 60, 16);
      ctx.fill();

      // Dancing EQ bars
      const bars = [14, 26, 18, 32, 20];
      bars.forEach((bH, bIdx) => {
        const animatedH = Math.min(36, bH + Math.sin(t * 12 + bIdx) * 8);
        ctx.fillStyle = "#00f2fe";
        ctx.fillRect(-20 + bIdx * 8, 18 - animatedH, 5, animatedH);
      });
    }

    ctx.restore();
  });
}

// The real logo file, so the promo never drifts from the app icon.
const brandIcon = new Image();
brandIcon.src = APP_ICON_URL;

function drawOrbitIcon(
  ctx: CanvasRenderingContext2D,
  cx: number,
  cy: number,
  size: number,
  tProgress: number,
) {
  ctx.save();
  ctx.translate(cx, cy);

  const half = size / 2;
  const r = size * 0.22;

  ctx.shadowColor = "rgba(0, 0, 0, 0.8)";
  ctx.shadowBlur = 40;
  if (brandIcon.complete) ctx.drawImage(brandIcon, -half, -half, size, size);
  ctx.shadowColor = "transparent";
  ctx.beginPath();
  ctx.roundRect(-half, -half, size, size, r);
  ctx.clip();

  // Diagonal specular light sheen sweeping across
  const sweep = ((tProgress * 2.0) % 1.5) - 0.25;
  const sheenGrad = ctx.createLinearGradient(
    -half + sweep * size * 2 - 80,
    -half,
    -half + sweep * size * 2 + 80,
    half,
  );
  sheenGrad.addColorStop(0, "rgba(255, 255, 255, 0)");
  sheenGrad.addColorStop(0.5, "rgba(255, 255, 255, 0.45)");
  sheenGrad.addColorStop(1, "rgba(255, 255, 255, 0)");

  ctx.fillStyle = sheenGrad;
  ctx.beginPath();
  ctx.roundRect(-half, -half, size, size, r);
  ctx.fill();

  ctx.restore();
}

function drawTikTokSafeZones(ctx: CanvasRenderingContext2D) {
  ctx.save();

  // Top header zone (Search, Following, For You)
  ctx.fillStyle = "rgba(255, 50, 50, 0.08)";
  ctx.fillRect(0, 0, WIDTH, 180);
  ctx.fillStyle = "rgba(255, 255, 255, 0.35)";
  ctx.font = "600 24px 'Inter', sans-serif";
  ctx.textAlign = "center";
  ctx.fillText("ZONE MASQUÉE PAR TIKTOK (RECHERCHE & ONGLETS)", WIDTH / 2, 90);

  // Right action icons zone (Like, Comment, Share, Sound disc)
  ctx.fillStyle = "rgba(255, 50, 50, 0.08)";
  ctx.fillRect(WIDTH - 180, 800, 180, 800);

  // Bottom caption zone (Username, caption, hashtags, music ticker)
  ctx.fillStyle = "rgba(255, 50, 50, 0.08)";
  ctx.fillRect(0, HEIGHT - 300, WIDTH, 300);
  ctx.fillText("ZONE MASQUÉE PAR TIKTOK (DESCRIPTION & BOUTONS)", WIDTH / 2, HEIGHT - 150);

  // Golden Safe Zone indicator border
  ctx.strokeStyle = "rgba(0, 242, 254, 0.25)";
  ctx.lineWidth = 2;
  ctx.setLineDash([8, 8]);
  ctx.strokeRect(40, 200, WIDTH - 240, HEIGHT - 520);

  ctx.restore();
}
