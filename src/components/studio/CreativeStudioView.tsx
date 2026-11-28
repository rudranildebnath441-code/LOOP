import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Download,
  Film,
  Music,
  Pause,
  Play,
  Plus,
  RefreshCw,
  RotateCcw,
  RotateCw,
  Save,
  Scissors,
  Shield,
  Sparkles,
  Trash2,
  Type,
  Upload,
  Volume2,
  X,
  XCircle,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type {
  CaptionCue,
  ClipRecord,
  ClipVariationRecord,
  CreatorDnaRecord,
  LicensedMusicTrack,
  RenderJobRecord,
  StudioEditConfig,
  StudioPresetId,
  TextOverlayItem,
} from '../../types/loop.ts';
import { GlassButton, GlassInput, GlassSurface, GlassTextarea, StatusLabel } from '../ui/Glass.tsx';
import type { AppRoute } from '../../pages/MarketingPage.tsx';

function formatTime(sec: number): string {
  const s = Math.max(0, sec);
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${String(m).padStart(2, '0')}:${rem.toFixed(1).padStart(4, '0')}`;
}

const CREATOR_PRESETS: Array<{
  id: Exclude<StudioPresetId, 'viral_podcast'>;
  name: string;
  subtitle: string;
  patch: Partial<StudioEditConfig>;
}> = [
  {
    id: 'clean_podcast',
    name: 'Clean Podcast',
    subtitle: 'Crisp bottom sentences · subtle fade · studio audio gate',
    patch: {
      preset: 'clean_podcast',
      captionMode: 'sentence',
      captionSize: 44,
      captionPosition: 'bottom',
      captionBgStyle: 'clean',
      captionAnimation: 'fade',
      framingFocus: 'center',
      framingMode: 'smart_crop',
      dynamicZoom: 'none',
      fps: 30,
      transitionStyle: 'fade',
      audioGainPercent: 100,
      normalizeAudio: true,
      fadeAudio: true,
      reduceNoise: true,
      watermarkEnabled: true,
    },
  },
  {
    id: 'dynamic_podcast',
    name: 'Dynamic Podcast',
    subtitle: 'Word-synced pop captions · auto focus · punch-in zoom',
    patch: {
      preset: 'dynamic_podcast',
      captionMode: 'word',
      captionSize: 52,
      captionPosition: 'middle',
      captionBgStyle: 'pill',
      captionAnimation: 'pop',
      framingFocus: 'auto',
      framingMode: 'smart_crop',
      dynamicZoom: 'emphasis',
      fps: 30,
      transitionStyle: 'fade',
      audioGainPercent: 105,
      normalizeAudio: true,
      fadeAudio: false,
      reduceNoise: true,
      watermarkEnabled: true,
    },
  },
  {
    id: 'educational',
    name: 'Educational',
    subtitle: 'Structured highlights · B-roll friendly · smooth pacing',
    patch: {
      preset: 'educational',
      captionMode: 'sentence',
      captionSize: 42,
      captionPosition: 'bottom',
      captionBgStyle: 'clean',
      captionAnimation: 'slide',
      framingFocus: 'center',
      framingMode: 'smart_crop',
      dynamicZoom: 'subtle',
      fps: 30,
      transitionStyle: 'fade',
      audioGainPercent: 100,
      normalizeAudio: true,
      fadeAudio: true,
      reduceNoise: true,
      watermarkEnabled: true,
    },
  },
  {
    id: 'documentary',
    name: 'Documentary',
    subtitle: 'Blur-fit 16:9 preservation · restrained outline type',
    patch: {
      preset: 'documentary',
      captionMode: 'sentence',
      captionSize: 38,
      captionPosition: 'bottom',
      captionBgStyle: 'outline',
      captionAnimation: 'fade',
      framingFocus: 'center',
      framingMode: 'blur_fit',
      dynamicZoom: 'subtle',
      fps: 30,
      transitionStyle: 'fade',
      audioGainPercent: 100,
      normalizeAudio: true,
      fadeAudio: true,
      reduceNoise: true,
      watermarkEnabled: false,
    },
  },
  {
    id: 'cinematic',
    name: 'Cinematic',
    subtitle: 'Letterbox blur-fit · gentle audio fades · zero clutter',
    patch: {
      preset: 'cinematic',
      captionMode: 'sentence',
      captionSize: 36,
      captionPosition: 'bottom',
      captionBgStyle: 'outline',
      captionAnimation: 'fade',
      framingFocus: 'center',
      framingMode: 'blur_fit',
      dynamicZoom: 'none',
      fps: 30,
      transitionStyle: 'fade',
      audioGainPercent: 100,
      normalizeAudio: true,
      fadeAudio: true,
      reduceNoise: false,
      watermarkEnabled: false,
    },
  },
  {
    id: 'high_energy',
    name: 'High Energy',
    subtitle: '60 fps crispness · bold center karaoke · 1.12x punch-in',
    patch: {
      preset: 'high_energy',
      captionMode: 'word',
      captionSize: 56,
      captionPosition: 'middle',
      captionBgStyle: 'pill',
      captionAnimation: 'pop',
      framingFocus: 'auto',
      framingMode: 'smart_crop',
      dynamicZoom: 'emphasis',
      fps: 60,
      transitionStyle: 'punch_in',
      audioGainPercent: 108,
      normalizeAudio: true,
      fadeAudio: false,
      reduceNoise: true,
      watermarkEnabled: true,
    },
  },
  {
    id: 'minimal',
    name: 'Minimal',
    subtitle: 'Quiet bottom captions · static frame · no watermark',
    patch: {
      preset: 'minimal',
      captionMode: 'sentence',
      captionSize: 36,
      captionPosition: 'bottom',
      captionBgStyle: 'clean',
      captionAnimation: 'none',
      framingFocus: 'center',
      framingMode: 'center',
      dynamicZoom: 'none',
      fps: 30,
      transitionStyle: 'none',
      audioGainPercent: 100,
      normalizeAudio: true,
      fadeAudio: true,
      reduceNoise: true,
      watermarkEnabled: false,
    },
  },
  {
    id: 'talking_head',
    name: 'Talking Head',
    subtitle: 'Word-synced lower third · subtle zoom · clean speech',
    patch: {
      preset: 'talking_head',
      captionMode: 'word',
      captionSize: 46,
      captionPosition: 'bottom',
      captionBgStyle: 'pill',
      captionAnimation: 'slide',
      framingFocus: 'center',
      framingMode: 'smart_crop',
      dynamicZoom: 'subtle',
      fps: 30,
      transitionStyle: 'fade',
      audioGainPercent: 102,
      normalizeAudio: true,
      fadeAudio: true,
      reduceNoise: true,
      removeSilence: true,
      watermarkEnabled: true,
    },
  },
];

function getPresetDefinition(presetId: StudioPresetId | string | undefined) {
  const normalized = presetId === 'viral_podcast' ? 'dynamic_podcast' : presetId;
  return CREATOR_PRESETS.find((p) => p.id === normalized) ?? CREATOR_PRESETS[1];
}

export function CreativeStudioView({
  clips,
  jobs,
  creatorDna,
  selectedClipId,
  onSelectClip,
  onRefresh,
  onNavigate,
  onError,
  onNotice,
}: {
  clips: ClipRecord[];
  jobs: RenderJobRecord[];
  creatorDna?: CreatorDnaRecord;
  selectedClipId: string | null;
  onSelectClip: (id: string) => void;
  onRefresh: () => Promise<void>;
  onNavigate: (route: AppRoute) => void;
  onError: (msg: string | null) => void;
  onNotice: (msg: string | null) => void;
}) {
  const activeClip = useMemo(
    () => clips.find((c) => c.id === selectedClipId) || clips[0] || null,
    [clips, selectedClipId]
  );

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [startSeconds, setStartSeconds] = useState(0);
  const [endSeconds, setEndSeconds] = useState(30);
  const [aspectRatio, setAspectRatio] = useState<'9:16' | '1:1' | '16:9' | '4:5'>('9:16');
  const [config, setConfig] = useState<StudioEditConfig | null>(null);
  const [activeTab, setActiveTab] = useState<'captions' | 'framing' | 'audio' | 'broll'>('captions');

  const [saving, setSaving] = useState(false);
  const [rendering, setRendering] = useState(false);
  const [loadingBroll, setLoadingBroll] = useState(false);
  const [uploadingMusic, setUploadingMusic] = useState(false);
  const [showSafeArea, setShowSafeArea] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [playheadOffset, setPlayheadOffset] = useState(0);

  const [musicLibrary, setMusicLibrary] = useState<LicensedMusicTrack[]>([]);
  const [previewTrackId, setPreviewTrackId] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [autosaveStatus, setAutosaveStatus] = useState<'idle' | 'pending' | 'saving' | 'saved'>('idle');
  const [variations, setVariations] = useState<ClipVariationRecord[]>([]);
  const [loadingVariations, setLoadingVariations] = useState(false);
  const [generatingVariations, setGeneratingVariations] = useState(false);
  const [selectingVariationId, setSelectingVariationId] = useState<string | null>(null);
  const [confirmDeleteClip, setConfirmDeleteClip] = useState(false);
  const [deletingClip, setDeletingClip] = useState(false);

  type StudioSnapshot = {
    title: string;
    description: string;
    startSeconds: number;
    endSeconds: number;
    aspectRatio: '9:16' | '1:1' | '16:9' | '4:5';
    showSafeArea: boolean;
    config: StudioEditConfig;
  };
  const [pastHistory, setPastHistory] = useState<StudioSnapshot[]>([]);
  const [futureHistory, setFutureHistory] = useState<StudioSnapshot[]>([]);
  const lastCommittedRef = useRef<string>('');
  const suppressHistoryRef = useRef(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);

  useEffect(() => {
    apiRequest<{ tracks: LicensedMusicTrack[] }>('/api/studio/music-library')
      .then((res) => setMusicLibrary(res.tracks || []))
      .catch(() => setMusicLibrary([]));
  }, []);

  useEffect(() => {
    if (!activeClip) return;
    suppressHistoryRef.current = true;
    const draftKey = `loop_studio_draft_${activeClip.id}`;
    let initialSnapshot: StudioSnapshot = {
      title: activeClip.title,
      description: activeClip.description,
      startSeconds: activeClip.startSeconds,
      endSeconds: activeClip.endSeconds,
      aspectRatio: activeClip.aspectRatio,
      showSafeArea: Boolean(activeClip.studioConfig?.safeAreaOverlay),
      config: activeClip.studioConfig,
    };

    try {
      const savedRaw = localStorage.getItem(draftKey);
      if (savedRaw) {
        const parsed = JSON.parse(savedRaw) as { updatedAt?: string; snapshot?: StudioSnapshot };
        if (
          parsed?.snapshot &&
          parsed.updatedAt &&
          new Date(parsed.updatedAt).getTime() > new Date(activeClip.updatedAt).getTime()
        ) {
          initialSnapshot = parsed.snapshot;
        }
      }
    } catch {
      // ignore localStorage parse error
    }

    setTitle(initialSnapshot.title);
    setDescription(initialSnapshot.description);
    setStartSeconds(initialSnapshot.startSeconds);
    setEndSeconds(initialSnapshot.endSeconds);
    setAspectRatio(initialSnapshot.aspectRatio);
    setConfig(initialSnapshot.config);
    setShowSafeArea(initialSnapshot.showSafeArea);
    setPastHistory([]);
    setFutureHistory([]);
    setDirty(false);
    setAutosaveStatus('idle');
    lastCommittedRef.current = JSON.stringify(initialSnapshot);
    setPlayheadOffset(0);
    setPlaying(false);
    setConfirmDeleteClip(false);
    const t = setTimeout(() => {
      suppressHistoryRef.current = false;
    }, 50);
    return () => clearTimeout(t);
  }, [activeClip?.id]);

  useEffect(() => {
    if (!activeClip?.id) {
      setVariations([]);
      return;
    }
    setLoadingVariations(true);
    apiRequest<{ variations: ClipVariationRecord[] }>(`/api/clips/${activeClip.id}/variations`)
      .then((res) => setVariations(res.variations || []))
      .catch(() => setVariations([]))
      .finally(() => setLoadingVariations(false));
  }, [activeClip?.id]);

  // Track edits for Undo/Redo + localStorage + debounced backend autosave
  useEffect(() => {
    if (!activeClip || !config || suppressHistoryRef.current) return;
    const currentSnapshot: StudioSnapshot = {
      title,
      description,
      startSeconds,
      endSeconds,
      aspectRatio,
      showSafeArea,
      config,
    };
    const serialized = JSON.stringify(currentSnapshot);
    if (serialized === lastCommittedRef.current) return;

    try {
      const prevParsed = lastCommittedRef.current ? (JSON.parse(lastCommittedRef.current) as StudioSnapshot) : null;
      if (prevParsed) {
        setPastHistory((prev) => [...prev.slice(-24), prevParsed]);
        setFutureHistory([]);
      }
    } catch {
      // ignore
    }
    lastCommittedRef.current = serialized;
    setDirty(true);
    setAutosaveStatus('pending');

    try {
      localStorage.setItem(
        `loop_studio_draft_${activeClip.id}`,
        JSON.stringify({ updatedAt: new Date().toISOString(), snapshot: currentSnapshot })
      );
    } catch {
      // ignore quota
    }

    const timer = setTimeout(() => {
      setAutosaveStatus('saving');
      apiRequest(`/api/clips/${activeClip.id}`, {
        method: 'PATCH',
        body: {
          title: currentSnapshot.title,
          description: currentSnapshot.description,
          startSeconds: currentSnapshot.startSeconds,
          endSeconds: currentSnapshot.endSeconds,
          aspectRatio: currentSnapshot.aspectRatio,
          captionStyle: getPresetDefinition(currentSnapshot.config.preset).name,
          studioConfig: { ...currentSnapshot.config, safeAreaOverlay: currentSnapshot.showSafeArea },
        },
      })
        .then(() => {
          setDirty(false);
          setAutosaveStatus('saved');
          try {
            localStorage.removeItem(`loop_studio_draft_${activeClip.id}`);
          } catch {
            // ignore
          }
        })
        .catch(() => {
          setAutosaveStatus('pending');
        });
    }, 1400);

    return () => clearTimeout(timer);
  }, [activeClip?.id, title, description, startSeconds, endSeconds, aspectRatio, showSafeArea, config]);

  // Warn user before leaving page with unsaved studio edits
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (!dirty) return;
      e.preventDefault();
      e.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty]);

  const applySnapshot = (snap: StudioSnapshot) => {
    suppressHistoryRef.current = true;
    setTitle(snap.title);
    setDescription(snap.description);
    setStartSeconds(snap.startSeconds);
    setEndSeconds(snap.endSeconds);
    setAspectRatio(snap.aspectRatio);
    setShowSafeArea(snap.showSafeArea);
    setConfig(snap.config);
    lastCommittedRef.current = JSON.stringify(snap);
    setDirty(true);
    setTimeout(() => {
      suppressHistoryRef.current = false;
    }, 30);
  };

  const handleUndo = () => {
    if (!config || pastHistory.length === 0) return;
    const prev = pastHistory[pastHistory.length - 1];
    const curr: StudioSnapshot = {
      title,
      description,
      startSeconds,
      endSeconds,
      aspectRatio,
      showSafeArea,
      config,
    };
    setPastHistory((h) => h.slice(0, -1));
    setFutureHistory((f) => [curr, ...f].slice(0, 25));
    applySnapshot(prev);
  };

  const handleRedo = () => {
    if (!config || futureHistory.length === 0) return;
    const next = futureHistory[0];
    const curr: StudioSnapshot = {
      title,
      description,
      startSeconds,
      endSeconds,
      aspectRatio,
      showSafeArea,
      config,
    };
    setFutureHistory((f) => f.slice(1));
    setPastHistory((h) => [...h.slice(-24), curr]);
    applySnapshot(next);
  };

  // Keyboard shortcuts: Cmd/Ctrl+Z (Undo) and Cmd/Ctrl+Shift+Z (Redo)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (!(e.metaKey || e.ctrlKey) || e.key.toLowerCase() !== 'z') return;
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA') return;
      e.preventDefault();
      if (e.shiftKey) {
        handleRedo();
      } else {
        handleUndo();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  const clipDuration = Math.max(1, endSeconds - startSeconds);

  const activeClipJob = useMemo(
    () => (activeClip ? jobs.find((j) => j.clipId === activeClip.id && j.jobType === 'video_render') : null),
    [jobs, activeClip]
  );

  const currentCaptionCue = useMemo(() => {
    if (!config?.captions?.length) return null;
    return (
      config.captions.find((c) => playheadOffset >= c.startSeconds && playheadOffset <= c.endSeconds) ||
      config.captions[0]
    );
  }, [config?.captions, playheadOffset]);

  const activeTextOverlays = useMemo(() => {
    const list = config?.textOverlays || [];
    return list.filter((ov) => playheadOffset >= ov.startSeconds && playheadOffset <= ov.endSeconds);
  }, [config?.textOverlays, playheadOffset]);

  // Sync video playback cleanly with clip start/end window
  useEffect(() => {
    const el = videoRef.current;
    if (!el) return;
    const onTimeUpdate = () => {
      const rel = el.currentTime - startSeconds;
      if (el.currentTime >= endSeconds) {
        el.pause();
        el.currentTime = startSeconds;
        setPlaying(false);
        setPlayheadOffset(0);
      } else {
        setPlayheadOffset(Math.max(0, rel));
      }
    };
    el.addEventListener('timeupdate', onTimeUpdate);
    return () => el.removeEventListener('timeupdate', onTimeUpdate);
  }, [startSeconds, endSeconds]);

  const togglePlayback = () => {
    const el = videoRef.current;
    if (!el) return;
    if (playing) {
      el.pause();
      setPlaying(false);
    } else {
      if (el.currentTime < startSeconds || el.currentTime >= endSeconds) {
        el.currentTime = startSeconds + playheadOffset;
      }
      el.volume = Math.min(1, Math.max(0, (config?.audioGainPercent ?? 100) / 100));
      void el.play();
      setPlaying(true);
    }
  };

  const seekPlayhead = (offset: number) => {
    const clamped = Math.max(0, Math.min(clipDuration, offset));
    setPlayheadOffset(clamped);
    if (videoRef.current) {
      videoRef.current.currentTime = startSeconds + clamped;
    }
  };

  const applyPreset = (presetId: StudioPresetId) => {
    if (!config) return;
    const def = getPresetDefinition(presetId);
    setConfig({
      ...config,
      ...def.patch,
      brandColor: def.patch.brandColor || creatorDna?.preferredColors?.[0] || config.brandColor,
      highlightColor: creatorDna?.preferredColors?.[0] || def.patch.highlightColor || config.highlightColor,
      captionFont: creatorDna?.typography || config.captionFont,
    });
    onNotice(`Applied ${def.name} studio preset.`);
  };

  const saveClipState = async (silent = false) => {
    if (!activeClip || !config) return;
    setSaving(true);
    onError(null);
    try {
      await apiRequest(`/api/clips/${activeClip.id}`, {
        method: 'PATCH',
        body: {
          title,
          description,
          startSeconds,
          endSeconds,
          aspectRatio,
          captionStyle: getPresetDefinition(config.preset).name,
          studioConfig: { ...config, safeAreaOverlay: showSafeArea },
        },
      });
      setDirty(false);
      setAutosaveStatus('saved');
      try {
        localStorage.removeItem(`loop_studio_draft_${activeClip.id}`);
      } catch {
        // ignore
      }
      await onRefresh();
      if (!silent) onNotice('Saved studio draft (timeline, captions, overlays, and framing).');
    } catch (err: any) {
      onError(err.message || 'Failed to save clip edits.');
    } finally {
      setSaving(false);
    }
  };

  const handleRender = async () => {
    if (!activeClip || !config) return;
    setRendering(true);
    onError(null);
    try {
      await saveClipState(true);
      await apiRequest(`/api/clips/${activeClip.id}/render`, { method: 'POST' });
      onNotice(`Queued 1080p FFmpeg render (${config.fps === 60 ? '60 fps' : '30 fps'}) with burned captions.`);
      await onRefresh();
    } catch (err: any) {
      onError(err.message || 'Failed to start render.');
    } finally {
      setRendering(false);
    }
  };

  const handleGenerateBroll = async () => {
    if (!activeClip) return;
    setLoadingBroll(true);
    onError(null);
    try {
      const res = await apiRequest<{ clip: ClipRecord }>(`/api/clips/${activeClip.id}/broll-suggestions`, {
        method: 'POST',
      });
      setConfig(res.clip.studioConfig);
      onNotice('Generated contextual B-roll suggestions from clip transcript.');
      await onRefresh();
    } catch (err: any) {
      onError(err.message || 'Unable to generate B-roll suggestions.');
    } finally {
      setLoadingBroll(false);
    }
  };

  const handleUploadBrollAsset = async (idx: number, file: File) => {
    if (!activeClip || !config) return;
    const formData = new FormData();
    formData.append('asset', file);
    try {
      const res = await apiRequest<{ fileName: string; storageKey: string }>(
        `/api/clips/${activeClip.id}/broll-asset`,
        {
          method: 'POST',
          formData,
        }
      );
      const nextBroll = [...config.brollSuggestions];
      nextBroll[idx] = {
        ...nextBroll[idx],
        attachedAssetName: res.fileName,
        attachedStorageKey: res.storageKey,
      };
      setConfig({ ...config, brollSuggestions: nextBroll });
      onNotice(`Attached user B-roll asset "${res.fileName}" for compositing.`);
    } catch (err: any) {
      onError(err.message || 'Failed to attach B-roll file.');
    }
  };

  const handleUploadMusicAsset = async (file: File) => {
    if (!activeClip || !config) return;
    setUploadingMusic(true);
    onError(null);
    const formData = new FormData();
    formData.append('music', file);
    try {
      const res = await apiRequest<{ fileName: string; storageKey: string }>(
        `/api/clips/${activeClip.id}/music-asset`,
        {
          method: 'POST',
          formData,
        }
      );
      setConfig({
        ...config,
        musicFileName: res.fileName,
        musicStorageKey: res.storageKey,
        musicVolumePercent: config.musicVolumePercent ?? 18,
      });
      onNotice(`Attached background music "${res.fileName}" with speech auto-ducking.`);
    } catch (err: any) {
      onError(err.message || 'Failed to upload background music.');
    } finally {
      setUploadingMusic(false);
    }
  };

  const handleGenerateVariations = async () => {
    if (!activeClip) return;
    setGeneratingVariations(true);
    onError(null);
    try {
      const res = await apiRequest<{ variations: ClipVariationRecord[] }>(
        `/api/clips/${activeClip.id}/variations`,
        { method: 'POST' }
      );
      setVariations(res.variations || []);
      onNotice('Generated 4 creative variations while preserving original timestamps and spoken captions.');
    } catch (err: any) {
      onError(err?.message || 'Unable to generate creative variations.');
    } finally {
      setGeneratingVariations(false);
    }
  };

  const handleSelectVariation = async (variation: ClipVariationRecord) => {
    setSelectingVariationId(variation.id);
    onError(null);
    try {
      const res = await apiRequest<{ clip: ClipRecord; variation: ClipVariationRecord }>(
        `/api/clips/variations/${variation.id}/select`,
        { method: 'POST' }
      );
      suppressHistoryRef.current = true;
      setTitle(res.clip.title);
      setDescription(res.clip.description);
      setAspectRatio(res.clip.aspectRatio);
      setConfig(res.clip.studioConfig);
      lastCommittedRef.current = JSON.stringify({
        title: res.clip.title,
        description: res.clip.description,
        startSeconds: res.clip.startSeconds,
        endSeconds: res.clip.endSeconds,
        aspectRatio: res.clip.aspectRatio,
        showSafeArea: Boolean(res.clip.studioConfig?.safeAreaOverlay),
        config: res.clip.studioConfig,
      });
      setDirty(false);
      setAutosaveStatus('saved');
      setVariations((prev) => prev.map((v) => ({ ...v, isSelected: v.id === variation.id })));
      setTimeout(() => {
        suppressHistoryRef.current = false;
      }, 40);
      await onRefresh();
      onNotice(`Applied ${variation.versionLabel} (${variation.targetPlatform}) to Content Studio.`);
    } catch (err: any) {
      onError(err?.message || 'Unable to apply variation.');
    } finally {
      setSelectingVariationId(null);
    }
  };

  const handleDeleteClip = async () => {
    if (!activeClip) return;
    setDeletingClip(true);
    onError(null);
    try {
      await apiRequest(`/api/clips/${activeClip.id}`, { method: 'DELETE' });
      setConfirmDeleteClip(false);
      onNotice(`Deleted clip "${activeClip.title}" and cleaned up rendered exports.`);
      await onRefresh();
    } catch (err: any) {
      onError(err?.message || 'Unable to delete clip.');
    } finally {
      setDeletingClip(false);
    }
  };

  if (clips.length === 0) {
    return (
      <GlassSurface className="p-10 text-center space-y-4">
        <div className="w-12 h-12 rounded-2xl bg-[#EDF8FF] border border-[#399FE2]/20 flex items-center justify-center text-[#399FE2] mx-auto">
          <Scissors className="h-5 w-5" />
        </div>
        <h2 className="font-display text-xl font-bold text-[#173C58]">Your Content Studio is ready</h2>
        <p className="text-sm text-[#6F899D] max-w-md mx-auto">
          Upload a video or run AI Content Intelligence on a project, then promote any candidate
          clip into Content Studio to edit captions, framing, and render 1080p exports.
        </p>
        <GlassButton onClick={() => onNavigate('/app')}>Go to Overview</GlassButton>
      </GlassSurface>
    );
  }

  if (!activeClip || !config) return null;

  const previewAspectClass =
    aspectRatio === '9:16'
      ? 'aspect-[9/16] max-w-[290px]'
      : aspectRatio === '1:1'
        ? 'aspect-square max-w-[360px]'
        : aspectRatio === '4:5'
          ? 'aspect-[4/5] max-w-[320px]'
          : 'aspect-video max-w-[560px]';

  const framingObjectPosition =
    config.framingFocus === 'left'
      ? 'object-left'
      : config.framingFocus === 'right'
        ? 'object-right'
        : 'object-center';

  const zoomScaleClass =
    config.dynamicZoom === 'emphasis'
      ? 'scale-[1.10]'
      : config.dynamicZoom === 'subtle'
        ? 'scale-[1.05]'
        : 'scale-100';

  return (
    <div className="space-y-6">
      {/* Clip Strip Selector + Presets Header */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-2 overflow-x-auto pb-1">
          {clips.map((c) => (
            <button
              key={c.id}
              type="button"
              onClick={() => onSelectClip(c.id)}
              className={`px-3.5 py-2 rounded-xl text-xs font-medium whitespace-nowrap shrink-0 border loop-transition cursor-pointer ${
                c.id === activeClip.id
                  ? 'bg-[#EDF8FF] border-[#399FE2] text-[#173C58] shadow-sm'
                  : 'bg-white/75 border-[#399FE2]/15 text-[#6F899D] hover:text-[#173C58]'
              }`}
            >
              {c.title}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1 mr-1">
            <GlassButton
              size="sm"
              variant="ghost"
              disabled={pastHistory.length === 0}
              onClick={handleUndo}
              title="Undo (Cmd/Ctrl+Z)"
              aria-label="Undo"
            >
              <RotateCcw className="h-3.5 w-3.5" />
            </GlassButton>
            <GlassButton
              size="sm"
              variant="ghost"
              disabled={futureHistory.length === 0}
              onClick={handleRedo}
              title="Redo (Cmd/Ctrl+Shift+Z)"
              aria-label="Redo"
            >
              <RotateCw className="h-3.5 w-3.5" />
            </GlassButton>
          </div>
          <span className="font-mono-tabular text-[11px] text-[#6F899D] mr-1">
            {autosaveStatus === 'saving'
              ? 'Autosaving...'
              : dirty || autosaveStatus === 'pending'
                ? 'Unsaved draft edits'
                : autosaveStatus === 'saved'
                  ? 'Draft saved'
                  : 'Synced'}
          </span>
          <GlassButton size="sm" variant="secondary" onClick={() => saveClipState(false)} loading={saving}>
            <Save className="h-3.5 w-3.5" /> Save Draft
          </GlassButton>
          <GlassButton size="sm" onClick={handleRender} loading={rendering}>
            <Film className="h-3.5 w-3.5" /> Export 1080p MP4
          </GlassButton>
          {confirmDeleteClip ? (
            <span className="inline-flex items-center gap-1.5 text-xs">
              <GlassButton size="sm" variant="danger" loading={deletingClip} onClick={handleDeleteClip}>
                Confirm delete
              </GlassButton>
              <GlassButton size="sm" variant="ghost" onClick={() => setConfirmDeleteClip(false)}>
                Cancel
              </GlassButton>
            </span>
          ) : (
            <GlassButton
              size="sm"
              variant="ghost"
              aria-label="Delete clip"
              title="Delete clip"
              onClick={() => setConfirmDeleteClip(true)}
            >
              <Trash2 className="h-3.5 w-3.5 text-[#6F899D]" />
            </GlassButton>
          )}
        </div>
      </div>

      {/* Stage Clarity Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 text-xs">
        {[
          { label: '1. Original Video', active: Boolean(activeClip.sourceStreamUrl), detail: activeClip.sourceStreamUrl ? 'Attached' : 'Missing source' },
          { label: '2. Selected Clip', active: true, detail: `${formatTime(startSeconds)} – ${formatTime(endSeconds)}` },
          { label: '3. Edited Preview', active: dirty || config.captions.length > 0 || (config.textOverlays?.length || 0) > 0, detail: `${config.captions.length} cues · ${config.textOverlays?.length || 0} overlays` },
          { label: '4. Final Export', active: activeClip.status === 'rendered' && Boolean(activeClip.outputUrl), detail: activeClip.status === 'rendered' ? '1080p MP4 ready' : activeClip.status },
        ].map((stage) => (
          <div
            key={stage.label}
            className={`px-3 py-2 rounded-xl border ${
              stage.active
                ? 'bg-[#EDF8FF]/85 border-[#399FE2]/30 text-[#173C58]'
                : 'bg-white/70 border-[#399FE2]/12 text-[#6F899D]'
            }`}
          >
            <p className="font-semibold text-[11px]">{stage.label}</p>
            <p className="font-mono-tabular text-[11px] text-[#6F899D] truncate">{stage.detail}</p>
          </div>
        ))}
      </div>

      {/* Main Studio Grid: Preview + Timeline on Left, Properties on Right */}
      <div className="grid xl:grid-cols-12 gap-6 items-start">
        {/* Left: Video Preview + Timeline */}
        <div className="xl:col-span-7 space-y-5">
          <GlassSurface variant="elevated" className="p-6 space-y-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="font-display text-base font-semibold text-[#173C58]">{title}</h2>
                <p className="font-mono-tabular text-xs text-[#6F899D]">
                  {formatTime(startSeconds)} – {formatTime(endSeconds)} · {clipDuration.toFixed(1)}s · {aspectRatio}
                  {activeClip.vitalityScore > 0 ? (
                    <span className="text-[#399FE2] font-semibold"> · Vitality {activeClip.vitalityScore}/100</span>
                  ) : null}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setShowSafeArea((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium rounded-xl border loop-transition cursor-pointer ${
                    showSafeArea
                      ? 'bg-[#EDF8FF] border-[#399FE2] text-[#173C58]'
                      : 'bg-white/75 border-[#399FE2]/15 text-[#6F899D] hover:text-[#173C58]'
                  }`}
                >
                  <Shield className="h-3.5 w-3.5" /> Safe Area
                </button>
                <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#EDF8FF] border border-[#399FE2]/15">
                  {(['9:16', '4:5', '1:1', '16:9'] as const).map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => setAspectRatio(ratio)}
                      className={`px-2.5 py-1 text-xs font-medium rounded-lg cursor-pointer loop-transition ${
                        aspectRatio === ratio ? 'bg-white text-[#173C58] shadow-sm' : 'text-[#6F899D]'
                      }`}
                    >
                      {ratio}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* Preview Viewport */}
            <div className="flex justify-center py-2 bg-[#F8FCFF] rounded-2xl border border-[#399FE2]/12 p-4">
              <div
                className={`relative w-full ${previewAspectClass} rounded-2xl overflow-hidden bg-[#173C58] shadow-lg`}
              >
                {activeClip.sourceStreamUrl ? (
                  <>
                    {config.framingMode === 'blur_fit' && (
                      <video
                        src={activeClip.sourceStreamUrl}
                        muted
                        playsInline
                        preload="metadata"
                        aria-hidden="true"
                        className="absolute inset-0 w-full h-full object-cover scale-125 blur-xl opacity-65 pointer-events-none"
                      />
                    )}
                    <video
                      ref={videoRef}
                      src={activeClip.sourceStreamUrl}
                      playsInline
                      preload="metadata"
                      style={
                        config.framingMode === 'blur_fit'
                          ? undefined
                          : {
                              objectPosition: `${Math.min(100, Math.max(0, 50 + (config.cropXOffset ?? 0)))}% ${Math.min(100, Math.max(0, 50 + (config.cropYOffset ?? 0)))}%`,
                            }
                      }
                      className={`relative w-full h-full ${
                        config.framingMode === 'blur_fit'
                          ? 'object-contain'
                          : `object-cover ${
                              config.cropXOffset || config.cropYOffset ? '' : framingObjectPosition
                            } ${zoomScaleClass}`
                      } loop-transition`}
                    />
                  </>
                ) : (
                  <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center text-white/85 space-y-2 bg-gradient-to-b from-[#173C58] to-[#235275]">
                    <Film className="h-7 w-7 text-[#70BDF0]" />
                    <p className="text-xs font-medium">No source video uploaded to this project</p>
                    <p className="text-[11px] text-white/65">
                      Upload a video on Overview to preview frames and run FFmpeg 1080p renders.
                    </p>
                  </div>
                )}

                {/* Safe Area Guides (Reels/Shorts/TikTok UI safe margins) */}
                {showSafeArea && (
                  <div className="absolute inset-0 pointer-events-none z-10">
                    <div className="absolute top-0 inset-x-0 h-[10%] bg-red-500/20 border-b border-dashed border-red-300/70 flex items-center justify-center">
                      <span className="text-[9px] font-mono-tabular text-white/90">TOP HUD UNSAFE</span>
                    </div>
                    <div className="absolute right-0 top-[25%] bottom-[16%] w-[16%] bg-red-500/20 border-l border-dashed border-red-300/70" />
                    <div className="absolute bottom-0 inset-x-0 h-[18%] bg-red-500/20 border-t border-dashed border-red-300/70 flex items-center justify-center">
                      <span className="text-[9px] font-mono-tabular text-white/90">CAPTION &amp; UI ZONE</span>
                    </div>
                  </div>
                )}

                {/* Watermark Preview */}
                {config.watermarkEnabled && (
                  <div className="absolute top-3 left-3 z-20 px-2 py-1 rounded-md bg-black/35 backdrop-blur-sm text-[10px] font-medium text-white/90">
                    {config.watermarkText || creatorDna?.brandName || 'LOOP Studio'}
                  </div>
                )}

                {/* Live Text Overlays Preview */}
                {activeTextOverlays.map((ov) => (
                  <div
                    key={ov.id}
                    className={`absolute left-4 right-4 z-20 flex justify-center pointer-events-none ${
                      ov.position === 'top'
                        ? 'top-12'
                        : ov.position === 'middle'
                          ? 'top-1/2 -translate-y-1/2'
                          : 'bottom-16'
                    }`}
                  >
                    <div
                      className={`px-3 py-1 rounded-lg text-center font-semibold leading-snug ${
                        ov.bgStyle === 'pill'
                          ? 'bg-[#173C58]/85 backdrop-blur-sm'
                          : ov.bgStyle === 'outline'
                            ? 'drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)]'
                            : 'bg-black/45'
                      }`}
                      style={{
                        color: ov.color || '#FFFFFF',
                        fontSize: `${Math.max(12, Math.round((ov.fontSize || 38) * 0.36))}px`,
                      }}
                    >
                      {ov.text}
                    </div>
                  </div>
                ))}

                {/* Live Caption Overlay Preview */}
                {currentCaptionCue && (
                  <div
                    className={`absolute left-4 right-4 z-20 flex justify-center pointer-events-none ${
                      config.captionPosition === 'top'
                        ? 'top-10'
                        : config.captionPosition === 'middle'
                          ? 'top-1/2 -translate-y-1/2'
                          : 'bottom-6'
                    }`}
                  >
                    <div
                      className={`px-3 py-1.5 rounded-lg text-center font-bold leading-snug ${
                        config.captionBgStyle === 'pill'
                          ? 'bg-[#173C58]/80 backdrop-blur-sm'
                          : config.captionBgStyle === 'outline'
                            ? 'drop-shadow-[0_2px_4px_rgba(0,0,0,0.9)]'
                            : 'bg-black/45'
                      }`}
                      style={{
                        fontFamily: config.captionFont,
                        fontSize: `${Math.max(13, Math.round(config.captionSize * 0.36))}px`,
                        color: config.brandColor || '#FFFFFF',
                      }}
                    >
                      {currentCaptionCue.text.split(' ').map((word, idx) => {
                        const clean = word.replace(/[^a-zA-Z0-9]/g, '').toLowerCase();
                        const isHi = currentCaptionCue.highlightWords.some(
                          (hw) => hw.toLowerCase() === clean
                        );
                        return (
                          <span
                            key={`${idx}-${word}`}
                            style={{ color: isHi ? config.highlightColor || '#70BDF0' : undefined }}
                          >
                            {word}{' '}
                          </span>
                        );
                      })}
                    </div>
                  </div>
                )}
              </div>
            </div>

            {/* Playback & Editing Timeline */}
            <div className="space-y-3 pt-1">
              <div className="flex items-center justify-between gap-3">
                <GlassButton
                  size="sm"
                  variant="secondary"
                  onClick={togglePlayback}
                  disabled={!activeClip.sourceStreamUrl}
                >
                  {playing ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                  {playing ? 'Pause' : 'Preview clip'}
                </GlassButton>
                <span className="font-mono-tabular text-xs text-[#6F899D]">
                  {formatTime(playheadOffset)} / {formatTime(clipDuration)}
                </span>
              </div>

              {/* Interactive Timeline Track */}
              <div className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 space-y-2.5">
                <input
                  type="range"
                  min={0}
                  max={clipDuration}
                  step={0.1}
                  value={playheadOffset}
                  onChange={(e) => seekPlayhead(Number(e.target.value))}
                  aria-label="Timeline playhead"
                  className="w-full accent-[#399FE2] cursor-pointer"
                />

                {/* Caption cues strip */}
                <div className="flex gap-1 overflow-x-auto pb-1">
                  {config.captions.map((cue) => (
                    <button
                      key={cue.id}
                      type="button"
                      onClick={() => seekPlayhead(cue.startSeconds)}
                      className="px-2 py-1 rounded-md bg-white border border-[#399FE2]/20 text-[11px] text-[#173C58] whitespace-nowrap cursor-pointer hover:border-[#399FE2]"
                    >
                      {cue.startSeconds.toFixed(1)}s · {cue.text.slice(0, 22)}
                    </button>
                  ))}
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <GlassInput
                    label="Trim In (sec)"
                    type="number"
                    step="0.5"
                    min="0"
                    value={String(startSeconds)}
                    onChange={(e) => setStartSeconds(Math.max(0, Number(e.target.value)))}
                  />
                  <GlassInput
                    label="Trim Out (sec)"
                    type="number"
                    step="0.5"
                    min="1"
                    value={String(endSeconds)}
                    onChange={(e) => setEndSeconds(Math.max(startSeconds + 1, Number(e.target.value)))}
                  />
                </div>
              </div>
            </div>
          </GlassSurface>

          {/* Export Status & Verified Output Card */}
          <GlassSurface className="p-6 space-y-4">
            <div className="flex items-center justify-between gap-4">
              <div>
                <h3 className="font-display text-base font-semibold text-[#173C58]">
                  Export &amp; Render Pipeline
                </h3>
                <p className="text-xs text-[#6F899D]">
                  Renders 1080p H.264 MP4 with burned captions, reframing, and normalized audio.
                </p>
              </div>
              <StatusLabel status={activeClipJob?.status || activeClip.status} />
            </div>

            {activeClipJob && (
              <div className="p-3.5 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 space-y-2">
                <div className="flex items-center justify-between text-xs">
                  <span className="font-medium text-[#173C58]">
                    {activeClipJob.stageLabel || activeClipJob.status}
                  </span>
                  <span className="font-mono-tabular text-[#6F899D]">
                    {activeClipJob.progress}% · Attempt {activeClipJob.attempts}/{activeClipJob.maxAttempts}
                  </span>
                </div>
                <div className="h-1.5 w-full rounded-full bg-white overflow-hidden">
                  <div
                    className="h-full bg-[#399FE2] loop-transition"
                    style={{ width: `${activeClipJob.progress}%` }}
                  />
                </div>
                {activeClipJob.errorMessage && (
                  <p className="text-xs text-red-700">{activeClipJob.errorMessage}</p>
                )}
                <div className="flex items-center gap-2">
                  {(activeClipJob.status === 'queued' || activeClipJob.status === 'processing') && (
                    <GlassButton
                      size="sm"
                      variant="ghost"
                      onClick={async () => {
                        await apiRequest(`/api/jobs/${activeClipJob.id}/cancel`, { method: 'POST' });
                        await onRefresh();
                      }}
                    >
                      <XCircle className="h-3.5 w-3.5" /> Cancel render
                    </GlassButton>
                  )}
                  {activeClipJob.status === 'failed' && (
                    <GlassButton
                      size="sm"
                      variant="secondary"
                      onClick={async () => {
                        await apiRequest(`/api/jobs/${activeClipJob.id}/retry`, { method: 'POST' });
                        await onRefresh();
                      }}
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Retry render
                    </GlassButton>
                  )}
                </div>
              </div>
            )}

            {activeClip.outputUrl && activeClip.status === 'rendered' && (
              <div className="pt-2 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-emerald-700">
                    Verified 1080p MP4 Export Ready
                  </span>
                  <a
                    href={`${activeClip.outputUrl}?download=1`}
                    download={`${title || 'loop-clip'}.mp4`}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#399FE2] hover:underline"
                  >
                    <Download className="h-3.5 w-3.5" /> Download MP4
                  </a>
                </div>
                <video controls src={activeClip.outputUrl} className="w-full max-h-72 rounded-xl bg-black/5" />
              </div>
            )}
          </GlassSurface>
        </div>

        {/* Right: Presets + Properties Panel */}
        <div className="xl:col-span-5 space-y-5">
          {/* Editing Presets */}
          <GlassSurface className="p-5 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-sm font-semibold text-[#173C58]">Creator Presets</h3>
              <span className="text-[11px] font-mono-tabular text-[#6F899D]">
                {config.fps === 60 ? '60 fps' : '30 fps'} · {(config.framingMode || 'smart_crop').replace('_', ' ')}
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
              {CREATOR_PRESETS.map((def) => {
                const normalizedPreset =
                  config.preset === 'viral_podcast' ? 'dynamic_podcast' : config.preset;
                const active = normalizedPreset === def.id;
                return (
                  <button
                    key={def.id}
                    type="button"
                    onClick={() => applyPreset(def.id)}
                    className={`p-2.5 rounded-xl text-left border loop-transition cursor-pointer ${
                      active
                        ? 'bg-[#EDF8FF] border-[#399FE2] shadow-sm'
                        : 'bg-white/75 border-[#399FE2]/15 hover:border-[#399FE2]/35'
                    }`}
                  >
                    <p className="font-display text-xs font-semibold text-[#173C58]">{def.name}</p>
                    <p className="text-[11px] text-[#6F899D] mt-0.5 leading-snug">{def.subtitle}</p>
                  </button>
                );
              })}
            </div>
          </GlassSurface>

          {/* Clip Metadata + Property Tabs */}
          <GlassSurface className="p-5 space-y-4">
            <GlassInput label="Clip title" value={title} onChange={(e) => setTitle(e.target.value)} />
            <GlassTextarea
              label="Publishing description"
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
            />

            {/* Segmented Tab Controls */}
            <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-[#EDF8FF] border border-[#399FE2]/15">
              {(
                [
                  { id: 'captions', label: 'Captions' },
                  { id: 'framing', label: 'Framing' },
                  { id: 'audio', label: 'Audio' },
                  { id: 'broll', label: 'B-Roll' },
                ] as const
              ).map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setActiveTab(tab.id)}
                  className={`py-1.5 text-xs font-medium rounded-lg cursor-pointer loop-transition ${
                    activeTab === tab.id ? 'bg-white text-[#173C58] shadow-sm' : 'text-[#6F899D]'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {activeTab === 'captions' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-[#173C58]">Caption Mode</span>
                    <select
                      value={config.captionMode}
                      onChange={(e) =>
                        setConfig({ ...config, captionMode: e.target.value as 'word' | 'sentence' })
                      }
                      className="w-full rounded-xl bg-white/85 px-3 py-2 text-xs text-[#173C58] border border-[#399FE2]/20"
                    >
                      <option value="word">Word-by-word</option>
                      <option value="sentence">Sentence blocks</option>
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-[#173C58]">Font Style</span>
                    <select
                      value={config.captionFont}
                      onChange={(e) => setConfig({ ...config, captionFont: e.target.value })}
                      className="w-full rounded-xl bg-white/85 px-3 py-2 text-xs text-[#173C58] border border-[#399FE2]/20"
                    >
                      <option value="Plus Jakarta Sans">Plus Jakarta Sans</option>
                      <option value="DM Sans">DM Sans</option>
                      <option value="Outfit">Outfit</option>
                      <option value="Manrope">Manrope</option>
                      <option value="JetBrains Mono">JetBrains Mono</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-3 gap-3">
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-[#173C58]">Position</span>
                    <select
                      value={config.captionPosition}
                      onChange={(e) =>
                        setConfig({ ...config, captionPosition: e.target.value as any })
                      }
                      className="w-full rounded-xl bg-white/85 px-2.5 py-2 text-xs text-[#173C58] border border-[#399FE2]/20"
                    >
                      <option value="bottom">Bottom</option>
                      <option value="middle">Middle</option>
                      <option value="top">Top</option>
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-[#173C58]">Style</span>
                    <select
                      value={config.captionBgStyle}
                      onChange={(e) =>
                        setConfig({ ...config, captionBgStyle: e.target.value as any })
                      }
                      className="w-full rounded-xl bg-white/85 px-2.5 py-2 text-xs text-[#173C58] border border-[#399FE2]/20"
                    >
                      <option value="clean">Clean</option>
                      <option value="pill">Backdrop</option>
                      <option value="outline">Outline</option>
                    </select>
                  </label>
                  <label className="block space-y-1">
                    <span className="text-xs font-medium text-[#173C58]">Size ({config.captionSize}px)</span>
                    <input
                      type="range"
                      min={28}
                      max={72}
                      value={config.captionSize}
                      onChange={(e) => setConfig({ ...config, captionSize: Number(e.target.value) })}
                      className="w-full accent-[#399FE2]"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="flex items-center justify-between p-2.5 rounded-xl bg-white/80 border border-[#399FE2]/15 text-xs">
                    <span className="text-[#173C58]">Text color</span>
                    <input
                      type="color"
                      value={config.brandColor}
                      onChange={(e) => setConfig({ ...config, brandColor: e.target.value })}
                      className="h-6 w-10 rounded cursor-pointer"
                    />
                  </label>
                  <label className="flex items-center justify-between p-2.5 rounded-xl bg-white/80 border border-[#399FE2]/15 text-xs">
                    <span className="text-[#173C58]">Highlight color</span>
                    <input
                      type="color"
                      value={config.highlightColor}
                      onChange={(e) => setConfig({ ...config, highlightColor: e.target.value })}
                      className="h-6 w-10 rounded cursor-pointer"
                    />
                  </label>
                </div>

                {/* Caption Cue List */}
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-medium text-[#173C58]">Caption Cues</span>
                    <button
                      type="button"
                      onClick={() => {
                        const newCue: CaptionCue = {
                          id: crypto.randomUUID(),
                          startSeconds: Number(playheadOffset.toFixed(1)),
                          endSeconds: Number(Math.min(clipDuration, playheadOffset + 3).toFixed(1)),
                          text: 'New caption cue',
                          highlightWords: [],
                        };
                        setConfig({ ...config, captions: [...config.captions, newCue] });
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#399FE2] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add cue
                    </button>
                  </div>
                  <div className="max-h-52 overflow-y-auto space-y-2 pr-1">
                    {config.captions.map((cue, idx) => (
                      <div
                        key={cue.id}
                        className="p-2.5 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 space-y-1.5"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 font-mono-tabular text-[11px] text-[#6F899D]">
                            <input
                              type="number"
                              step="0.1"
                              min={0}
                              aria-label="Cue start seconds"
                              value={cue.startSeconds}
                              onChange={(e) => {
                                const next = [...config.captions];
                                next[idx] = { ...cue, startSeconds: Math.max(0, Number(e.target.value)) };
                                setConfig({ ...config, captions: next });
                              }}
                              className="w-14 rounded bg-white px-1.5 py-0.5 text-[11px] text-[#173C58] border border-[#399FE2]/20"
                            />
                            <span>–</span>
                            <input
                              type="number"
                              step="0.1"
                              min={0.1}
                              aria-label="Cue end seconds"
                              value={cue.endSeconds}
                              onChange={(e) => {
                                const next = [...config.captions];
                                next[idx] = {
                                  ...cue,
                                  endSeconds: Math.max(cue.startSeconds + 0.1, Number(e.target.value)),
                                };
                                setConfig({ ...config, captions: next });
                              }}
                              className="w-14 rounded bg-white px-1.5 py-0.5 text-[11px] text-[#173C58] border border-[#399FE2]/20"
                            />
                            <span>s</span>
                          </div>
                          <button
                            type="button"
                            onClick={() =>
                              setConfig({
                                ...config,
                                captions: config.captions.filter((c) => c.id !== cue.id),
                              })
                            }
                            aria-label="Delete caption cue"
                            className="text-[#6F899D] hover:text-red-600 cursor-pointer"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                        <input
                          type="text"
                          value={cue.text}
                          onChange={(e) => {
                            const next = [...config.captions];
                            next[idx] = { ...cue, text: e.target.value };
                            setConfig({ ...config, captions: next });
                          }}
                          className="w-full rounded-lg bg-white px-2.5 py-1.5 text-xs text-[#173C58] border border-[#399FE2]/15"
                        />
                      </div>
                    ))}
                  </div>
                </div>

                {/* Burn-In Text Overlays */}
                <div className="pt-3 border-t border-[#399FE2]/12 space-y-2">
                  <div className="flex items-center justify-between">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#173C58]">
                      <Type className="h-3.5 w-3.5 text-[#399FE2]" /> Burn-In Text Overlays
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        const ov: TextOverlayItem = {
                          id: crypto.randomUUID(),
                          text: 'Key Takeaway',
                          startSeconds: Number(playheadOffset.toFixed(1)),
                          endSeconds: Number(Math.min(clipDuration, playheadOffset + 4).toFixed(1)),
                          position: 'top',
                          color: '#FFFFFF',
                          fontSize: 38,
                          bgStyle: 'pill',
                        };
                        setConfig({
                          ...config,
                          textOverlays: [...(config.textOverlays || []), ov],
                        });
                      }}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#399FE2] cursor-pointer"
                    >
                      <Plus className="h-3.5 w-3.5" /> Add overlay
                    </button>
                  </div>
                  {(config.textOverlays || []).length === 0 ? (
                    <p className="text-[11px] text-[#6F899D]">
                      Add optional timed headline or callout overlays rendered via FFmpeg drawtext.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-48 overflow-y-auto pr-1">
                      {(config.textOverlays || []).map((ov, idx) => (
                        <div
                          key={ov.id}
                          className="p-2.5 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 space-y-2"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <input
                              type="text"
                              value={ov.text}
                              onChange={(e) => {
                                const next = [...(config.textOverlays || [])];
                                next[idx] = { ...ov, text: e.target.value };
                                setConfig({ ...config, textOverlays: next });
                              }}
                              className="flex-1 rounded-lg bg-white px-2.5 py-1 text-xs text-[#173C58] border border-[#399FE2]/15"
                            />
                            <button
                              type="button"
                              onClick={() =>
                                setConfig({
                                  ...config,
                                  textOverlays: (config.textOverlays || []).filter((item) => item.id !== ov.id),
                                })
                              }
                              aria-label="Delete text overlay"
                              className="text-[#6F899D] hover:text-red-600 cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                          <div className="grid grid-cols-4 gap-1.5 text-[11px]">
                            <select
                              value={ov.position}
                              onChange={(e) => {
                                const next = [...(config.textOverlays || [])];
                                next[idx] = { ...ov, position: e.target.value as TextOverlayItem['position'] };
                                setConfig({ ...config, textOverlays: next });
                              }}
                              className="rounded bg-white px-1.5 py-1 border border-[#399FE2]/15 text-[#173C58]"
                            >
                              <option value="top">Top</option>
                              <option value="middle">Middle</option>
                              <option value="bottom">Bottom</option>
                            </select>
                            <input
                              type="number"
                              step="0.5"
                              min={0}
                              value={ov.startSeconds}
                              onChange={(e) => {
                                const next = [...(config.textOverlays || [])];
                                next[idx] = { ...ov, startSeconds: Math.max(0, Number(e.target.value)) };
                                setConfig({ ...config, textOverlays: next });
                              }}
                              className="rounded bg-white px-1.5 py-1 border border-[#399FE2]/15 font-mono-tabular text-[#173C58]"
                              title="Start seconds"
                            />
                            <input
                              type="number"
                              step="0.5"
                              min={0.5}
                              value={ov.endSeconds}
                              onChange={(e) => {
                                const next = [...(config.textOverlays || [])];
                                next[idx] = { ...ov, endSeconds: Math.max(ov.startSeconds + 0.5, Number(e.target.value)) };
                                setConfig({ ...config, textOverlays: next });
                              }}
                              className="rounded bg-white px-1.5 py-1 border border-[#399FE2]/15 font-mono-tabular text-[#173C58]"
                              title="End seconds"
                            />
                            <input
                              type="color"
                              value={ov.color || '#FFFFFF'}
                              onChange={(e) => {
                                const next = [...(config.textOverlays || [])];
                                next[idx] = { ...ov, color: e.target.value };
                                setConfig({ ...config, textOverlays: next });
                              }}
                              className="h-6 w-full rounded cursor-pointer"
                              title="Overlay color"
                            />
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'framing' && (
              <div className="space-y-4">
                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-[#173C58]">Framing Mode</span>
                    <select
                      value={config.framingMode || 'smart_crop'}
                      onChange={(e) => {
                        const mode = e.target.value as NonNullable<StudioEditConfig['framingMode']>;
                        setConfig({
                          ...config,
                          framingMode: mode,
                          framingFocus:
                            mode === 'left' || mode === 'right' || mode === 'center' ? mode : 'auto',
                        });
                      }}
                      className="w-full rounded-xl bg-white/85 px-3 py-2 text-xs text-[#173C58] border border-[#399FE2]/20"
                    >
                      <option value="smart_crop">Smart Subject Crop</option>
                      <option value="blur_fit">Blur-Fit Background</option>
                      <option value="center">Center Crop</option>
                      <option value="left">Left Speaker Bias</option>
                      <option value="right">Right Speaker Bias</option>
                    </select>
                  </label>

                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-[#173C58]">Output Frame Rate</span>
                    <select
                      value={String(config.fps || 30)}
                      onChange={(e) =>
                        setConfig({ ...config, fps: Number(e.target.value) === 60 ? 60 : 30 })
                      }
                      className="w-full rounded-xl bg-white/85 px-3 py-2 text-xs text-[#173C58] border border-[#399FE2]/20"
                    >
                      <option value="30">30 fps (Standard)</option>
                      <option value="60">60 fps (High Motion)</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-[#173C58]">Dynamic Emphasis Zoom</span>
                    <select
                      value={config.dynamicZoom}
                      onChange={(e) => setConfig({ ...config, dynamicZoom: e.target.value as any })}
                      className="w-full rounded-xl bg-white/85 px-3 py-2 text-xs text-[#173C58] border border-[#399FE2]/20"
                    >
                      <option value="none">None (Static)</option>
                      <option value="subtle">Subtle 1.06x</option>
                      <option value="emphasis">Punch-In 1.12x</option>
                    </select>
                  </label>

                  <label className="block space-y-1.5">
                    <span className="text-xs font-medium text-[#173C58]">Clip Transition</span>
                    <select
                      value={config.transitionStyle || 'fade'}
                      onChange={(e) =>
                        setConfig({
                          ...config,
                          transitionStyle: e.target.value as StudioEditConfig['transitionStyle'],
                        })
                      }
                      className="w-full rounded-xl bg-white/85 px-3 py-2 text-xs text-[#173C58] border border-[#399FE2]/20"
                    >
                      <option value="fade">Smooth Video Fade</option>
                      <option value="punch_in">Punch-In Cut</option>
                      <option value="none">Hard Cut (None)</option>
                    </select>
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3 p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15">
                  <label className="block space-y-1">
                    <span className="flex items-center justify-between text-[11px] font-medium text-[#173C58]">
                      <span>Horizontal Crop Offset</span>
                      <span className="font-mono-tabular">{config.cropXOffset ?? 0}%</span>
                    </span>
                    <input
                      type="range"
                      min={-50}
                      max={50}
                      step={2}
                      value={config.cropXOffset ?? 0}
                      onChange={(e) => setConfig({ ...config, cropXOffset: Number(e.target.value) })}
                      className="w-full accent-[#399FE2]"
                    />
                  </label>
                  <label className="block space-y-1">
                    <span className="flex items-center justify-between text-[11px] font-medium text-[#173C58]">
                      <span>Vertical Crop Offset</span>
                      <span className="font-mono-tabular">{config.cropYOffset ?? 0}%</span>
                    </span>
                    <input
                      type="range"
                      min={-50}
                      max={50}
                      step={2}
                      value={config.cropYOffset ?? 0}
                      onChange={(e) => setConfig({ ...config, cropYOffset: Number(e.target.value) })}
                      className="w-full accent-[#399FE2]"
                    />
                  </label>
                </div>

                <label className="flex items-center justify-between p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 text-xs cursor-pointer">
                  <span className="font-medium text-[#173C58]">Include Brand Watermark</span>
                  <input
                    type="checkbox"
                    checked={config.watermarkEnabled}
                    onChange={(e) => setConfig({ ...config, watermarkEnabled: e.target.checked })}
                    className="accent-[#399FE2]"
                  />
                </label>

                {config.watermarkEnabled && (
                  <GlassInput
                    label="Watermark Text"
                    placeholder={creatorDna?.brandName || 'LOOP Studio'}
                    value={config.watermarkText ?? ''}
                    onChange={(e) => setConfig({ ...config, watermarkText: e.target.value })}
                  />
                )}
              </div>
            )}

            {activeTab === 'audio' && (
              <div className="space-y-4">
                <label className="block space-y-1.5">
                  <span className="flex items-center justify-between text-xs font-medium text-[#173C58]">
                    <span className="inline-flex items-center gap-1.5">
                      <Volume2 className="h-3.5 w-3.5 text-[#399FE2]" /> Output Gain
                    </span>
                    <span className="font-mono-tabular">{config.audioGainPercent}%</span>
                  </span>
                  <input
                    type="range"
                    min={0}
                    max={200}
                    step={5}
                    value={config.audioGainPercent}
                    onChange={(e) => setConfig({ ...config, audioGainPercent: Number(e.target.value) })}
                    className="w-full accent-[#399FE2]"
                  />
                </label>

                <label className="flex items-center justify-between p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 text-xs cursor-pointer">
                  <span className="font-medium text-[#173C58]">Normalize speech loudness (-16 LUFS)</span>
                  <input
                    type="checkbox"
                    checked={config.normalizeAudio}
                    onChange={(e) => setConfig({ ...config, normalizeAudio: e.target.checked })}
                    className="accent-[#399FE2]"
                  />
                </label>

                <label className="flex items-center justify-between p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 text-xs cursor-pointer">
                  <span className="font-medium text-[#173C58]">Reduce background room noise (FFmpeg afftdn)</span>
                  <input
                    type="checkbox"
                    checked={Boolean(config.reduceNoise)}
                    onChange={(e) => setConfig({ ...config, reduceNoise: e.target.checked })}
                    className="accent-[#399FE2]"
                  />
                </label>

                <label className="flex items-center justify-between p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 text-xs cursor-pointer">
                  <span className="font-medium text-[#173C58]">Clean dead-air pauses (sync-safe speech gate)</span>
                  <input
                    type="checkbox"
                    checked={Boolean(config.removeSilence)}
                    onChange={(e) => setConfig({ ...config, removeSilence: e.target.checked })}
                    className="accent-[#399FE2]"
                  />
                </label>

                <label className="flex items-center justify-between p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 text-xs cursor-pointer">
                  <span className="font-medium text-[#173C58]">Smooth audio fade in &amp; out</span>
                  <input
                    type="checkbox"
                    checked={config.fadeAudio}
                    onChange={(e) => setConfig({ ...config, fadeAudio: e.target.checked })}
                    className="accent-[#399FE2]"
                  />
                </label>

                {/* Background Music & Speech Auto-Ducking */}
                <div className="p-3.5 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 space-y-3">
                  <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[#173C58]">
                      <Music className="h-3.5 w-3.5 text-[#399FE2]" />
                      Background Music (auto-ducked under speech)
                    </span>
                    <label className="inline-flex items-center gap-1 text-xs font-medium text-[#399FE2] cursor-pointer hover:underline">
                      <Upload className="h-3 w-3" /> {uploadingMusic ? 'Uploading...' : 'Upload track'}
                      <input
                        type="file"
                        accept="audio/mpeg,audio/mp3,audio/wav,audio/aac,audio/mp4,audio/ogg,.mp3,.wav,.m4a,.aac,.ogg"
                        className="sr-only"
                        disabled={uploadingMusic}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleUploadMusicAsset(file);
                        }}
                      />
                    </label>
                  </div>

                  {config.musicStorageKey ? (
                    <div className="space-y-2.5">
                      <div className="flex items-center justify-between text-xs bg-white px-2.5 py-1.5 rounded-lg border border-[#399FE2]/15">
                        <span className="text-[#173C58] truncate">{config.musicFileName || 'Attached track'}</span>
                        <button
                          type="button"
                          onClick={() =>
                            setConfig({ ...config, musicStorageKey: null, musicFileName: null })
                          }
                          aria-label="Remove background music"
                          className="text-[#6F899D] hover:text-red-600 cursor-pointer"
                        >
                          <X className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <label className="block space-y-1">
                        <span className="flex items-center justify-between text-[11px] text-[#6F899D]">
                          <span>Music Bed Volume</span>
                          <span className="font-mono-tabular">{config.musicVolumePercent ?? 18}%</span>
                        </span>
                        <input
                          type="range"
                          min={5}
                          max={50}
                          step={1}
                          value={config.musicVolumePercent ?? 18}
                          onChange={(e) =>
                            setConfig({ ...config, musicVolumePercent: Number(e.target.value) })
                          }
                          className="w-full accent-[#399FE2]"
                        />
                      </label>
                    </div>
                  ) : (
                    <p className="text-[11px] text-[#6F899D]">
                      Optional: pick a built-in licensed bed below or upload MP3/WAV/M4A. FFmpeg sidechain compression automatically ducks music when the speaker talks.
                    </p>
                  )}

                  {musicLibrary.length > 0 && (
                    <div className="pt-2 border-t border-[#399FE2]/12 space-y-2">
                      <p className="text-[11px] font-semibold text-[#173C58]">
                        Built-in Licensed Music Library
                      </p>
                      <audio
                        ref={previewAudioRef}
                        onEnded={() => setPreviewTrackId(null)}
                        className="hidden"
                      />
                      <div className="space-y-1.5">
                        {musicLibrary.map((track) => {
                          const selected = config.musicStorageKey === track.storageKey;
                          const isPreviewing = previewTrackId === track.id;
                          return (
                            <div
                              key={track.id}
                              className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-lg bg-white border border-[#399FE2]/15 text-xs"
                            >
                              <div className="min-w-0">
                                <p className="font-medium text-[#173C58] truncate">{track.title}</p>
                                <p className="font-mono-tabular text-[10px] text-[#6F899D]">
                                  {track.mood} · {track.bpm} BPM · {track.durationSeconds}s
                                </p>
                              </div>
                              <div className="flex items-center gap-1.5 shrink-0">
                                <button
                                  type="button"
                                  onClick={() => {
                                    const audio = previewAudioRef.current;
                                    if (!audio) return;
                                    if (isPreviewing) {
                                      audio.pause();
                                      setPreviewTrackId(null);
                                    } else {
                                      audio.src = track.streamUrl;
                                      void audio.play().catch(() => undefined);
                                      setPreviewTrackId(track.id);
                                    }
                                  }}
                                  className="px-2 py-1 rounded border border-[#399FE2]/20 text-[11px] text-[#173C58] hover:bg-[#EDF8FF] cursor-pointer"
                                >
                                  {isPreviewing ? 'Stop' : 'Preview'}
                                </button>
                                <button
                                  type="button"
                                  onClick={() =>
                                    setConfig({
                                      ...config,
                                      musicStorageKey: track.storageKey,
                                      musicFileName: `${track.title} (Licensed)`,
                                      musicVolumePercent: config.musicVolumePercent ?? 18,
                                    })
                                  }
                                  className={`px-2 py-1 rounded text-[11px] font-medium cursor-pointer ${
                                    selected
                                      ? 'bg-[#399FE2] text-white'
                                      : 'bg-[#EDF8FF] text-[#173C58] hover:bg-[#399FE2] hover:text-white'
                                  }`}
                                >
                                  {selected ? 'Attached' : 'Use'}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              </div>
            )}

            {activeTab === 'broll' && (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs text-[#6F899D]">
                    AI suggests visual cutaways; attach your own licensed media files.
                  </p>
                  <GlassButton size="sm" variant="secondary" onClick={handleGenerateBroll} loading={loadingBroll}>
                    <Sparkles className="h-3.5 w-3.5" /> Suggest B-Roll
                  </GlassButton>
                </div>

                {config.brollSuggestions.length === 0 ? (
                  <p className="text-xs text-[#6F899D] py-2">
                    No B-roll cues yet. Click &ldquo;Suggest B-Roll&rdquo; to analyze this clip&apos;s script.
                  </p>
                ) : (
                  <div className="space-y-2.5 max-h-60 overflow-y-auto pr-1">
                    {config.brollSuggestions.map((b, idx) => (
                      <div
                        key={`${b.timestampSeconds}-${idx}`}
                        className="p-3 rounded-xl bg-[#F8FCFF] border border-[#399FE2]/15 space-y-1.5"
                      >
                        <div className="flex items-center justify-between text-xs">
                          <span className="font-semibold text-[#173C58]">{b.query}</span>
                          <span className="font-mono-tabular text-[#6F899D]">
                            @{b.timestampSeconds.toFixed(1)}s ({b.durationSeconds.toFixed(1)}s)
                          </span>
                        </div>
                        <p className="text-xs text-[#6F899D]">{b.reason}</p>
                        <div className="flex items-center justify-between pt-1">
                          <span className="text-[11px] text-[#6F899D]">
                            {b.attachedAssetName ? `Attached: ${b.attachedAssetName}` : 'No user asset attached'}
                          </span>
                          <label className="inline-flex items-center gap-1 text-xs font-medium text-[#399FE2] cursor-pointer hover:underline">
                            <Upload className="h-3 w-3" /> Attach file
                            <input
                              type="file"
                              accept="video/mp4,video/quicktime,image/png,image/jpeg"
                              className="sr-only"
                              onChange={(e) => {
                                const file = e.target.files?.[0];
                                if (file) void handleUploadBrollAsset(idx, file);
                              }}
                            />
                          </label>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </GlassSurface>
        </div>
      </div>

      {/* AI Creative Variations Comparison */}
      <GlassSurface className="p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-[#173C58]">
              AI Creative Variations
            </h3>
            <p className="text-xs text-[#6F899D]">
              Generate 4 packaging, caption, and framing directions for this clip—strictly preserving original timecodes ({formatTime(startSeconds)}–{formatTime(endSeconds)}) and spoken words.
            </p>
          </div>
          <GlassButton size="sm" onClick={handleGenerateVariations} loading={generatingVariations}>
            <Sparkles className="h-3.5 w-3.5" />
            {variations.length > 0 ? 'Regenerate Variations' : 'Generate 4 Variations'}
          </GlassButton>
        </div>

        {loadingVariations ? (
          <p className="text-xs text-[#6F899D]">Loading saved variations...</p>
        ) : variations.length === 0 ? (
          <p className="text-xs text-[#6F899D]">
            No creative variations generated for this clip yet. Click &ldquo;Generate 4 Variations&rdquo; to compare hooks, framing, and caption systems side by side.
          </p>
        ) : (
          <div className="grid md:grid-cols-2 xl:grid-cols-4 gap-4">
            {variations.map((v) => (
              <div
                key={v.id}
                className={`p-4 rounded-2xl border flex flex-col justify-between gap-3 ${
                  v.isSelected
                    ? 'bg-[#EDF8FF]/85 border-[#399FE2]'
                    : 'bg-[#F8FCFF] border-[#399FE2]/15'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="font-display font-semibold text-[#173C58]">
                      {v.versionLabel} · {v.targetPlatform}
                    </span>
                    <span className="font-mono-tabular text-[11px] text-[#399FE2]">
                      {v.aspectRatio}
                    </span>
                  </div>
                  <p className="font-mono-tabular text-[11px] text-[#6F899D]">
                    {formatTime(startSeconds)}–{formatTime(endSeconds)} · {v.captionStyle} · {v.editingIntensity}
                  </p>
                  <p className="text-xs font-semibold text-[#173C58] leading-snug">
                    “{v.hookLine}”
                  </p>
                  <p className="text-xs text-[#173C58] truncate">{v.title}</p>
                  <p className="text-[11px] text-[#6F899D] leading-relaxed">{v.rationale}</p>
                </div>
                <GlassButton
                  size="sm"
                  variant={v.isSelected ? 'secondary' : 'primary'}
                  loading={selectingVariationId === v.id}
                  onClick={() => void handleSelectVariation(v)}
                >
                  {v.isSelected ? 'Applied in Studio' : 'Apply Variation'}
                </GlassButton>
              </div>
            ))}
          </div>
        )}
      </GlassSurface>
    </div>
  );
}
