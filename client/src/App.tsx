import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { api } from './api';
import {
  getSoundPreset,
  playAlertSound,
  playToggleSound,
  previewAlertSound,
  requestNotificationPermission,
  setSoundPreset,
  showDesktopNotification,
  SOUND_PRESETS,
  type SoundPresetId,
  unlockAudio,
} from './alerts';
import { fmt, fmtRelative } from './util';
import { buildRows, collapse, stats, type WordChunk } from './diffRows';
import type { DataHistoryRow, Entry, HistoryRow, ObjectRow, View } from './types';

interface NotificationItem {
  id: string;
  kind: 'ddl' | 'data';
  badge: string;
  title: string;
  detail: string;
  time: string;
  read: boolean;
  historyId?: number;
  ddlRow?: HistoryRow;
  dataRow?: DataHistoryRow;
}

function parseJsonObj(raw: string | null | undefined): Record<string, unknown> {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function sqlLit(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const raw = typeof v === 'object' ? JSON.stringify(v) : String(v);
  return `'${raw.replace(/'/g, "''")}'`;
}

function formatCellVal(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

function buildDataNotificationSql(row: DataHistoryRow): string {
  const target = `[${row.SchemaName}].[${row.TableName}]`;
  const pk = parseJsonObj(row.PrimaryKeyJson);
  const oldObj = parseJsonObj(row.OldRowJson);
  const newObj = parseJsonObj(row.NewRowJson);

  const whereSource = Object.keys(pk).length > 0 ? pk : oldObj;
  const whereClauses = Object.entries(whereSource)
    .slice(0, 6)
    .map(([k, v]) => (v === null || v === undefined ? `[${k}] IS NULL` : `[${k}] = ${sqlLit(v)}`));
  const whereSql = whereClauses.length > 0 ? `\nWHERE ${whereClauses.join(' AND ')}` : '';

  if (row.Operation === 'DELETE') {
    if (!whereSql) return '-- Unable to build safe WHERE clause (no row data captured)';
    return `DELETE FROM ${target}${whereSql};`;
  }

  const changed = Object.keys(newObj).filter((k) => formatCellVal(oldObj[k]) !== formatCellVal(newObj[k]));
  const setCols = (changed.length > 0 ? changed : Object.keys(newObj).slice(0, 8)).map(
    (k) => `  [${k}] = ${sqlLit(newObj[k])}`
  );
  return `UPDATE ${target}\nSET\n${setCols.join(',\n')}${whereSql};`;
}
import ObjectList from './components/ObjectList';
import ActivityFeed from './components/ActivityFeed';
import EntryList from './components/EntryList';
import DiffView from './components/DiffView';
import QueryConsole from './components/QueryConsole';
import SchemaCompareView from './components/SchemaCompareView';
import SplashScreen from './components/SplashScreen';
import DatabaseSelector from './components/DatabaseSelector';
import SpotlightCard from './components/ui/SpotlightCard';
import BorderBeam from './components/ui/BorderBeam';
import SmoothScroll from './components/ui/SmoothScroll';
import InteractiveGrid from './components/ui/InteractiveGrid';
import ShimmerText from './components/ui/ShimmerText';
const Chronicle3D = lazy(() => import('./components/ui/Chronicle3D'));
const HeaderWalker3D = lazy(() => import('./components/ui/HeaderWalker3D'));
import ThemePicker, { THEMES, type ThemeId } from './components/ThemePicker';

type Tab = 'objects' | 'activity';
type Theme = ThemeId;

export default function App() {
  // Splash Screen State
  const [showSplash, setShowSplash] = useState(true);
  const [splashFading, setSplashFading] = useState(false);
  const splashDoneRef = useRef(false);

  // Database selection state
  const [currentDb, setCurrentDb] = useState<string>(() => api.getDatabase());
  const [showDbSelector, setShowDbSelector] = useState(false);

  useEffect(() => {
    let fadeTimer: number | undefined;
    const timer = window.setTimeout(() => {
      if (splashDoneRef.current) return;
      splashDoneRef.current = true;
      setSplashFading(true);
      fadeTimer = window.setTimeout(() => {
        setShowSplash(false);
        setShowDbSelector(true);
      }, 450);
    }, 1700);
    return () => {
      window.clearTimeout(timer);
      if (fadeTimer) window.clearTimeout(fadeTimer);
    };
  }, []);

  const dismissSplash = () => {
    if (splashDoneRef.current) return;
    splashDoneRef.current = true;
    setSplashFading(true);
    window.setTimeout(() => {
      setShowSplash(false);
      setShowDbSelector(true);
    }, 250);
  };

  const handleSelectDb = (dbName: string) => {
    api.setDatabase(dbName);
    setCurrentDb(dbName);
    setShowDbSelector(false);
    // Reset selections on database switch
    setObj(undefined);
    setTimeline([]);
    setView({ kind: 'empty' });
    setBasket([]);
  };

  // Initialize tab from URL parameter (e.g. from PWA shortcut)
  const [tab, setTab] = useState<Tab>(() => {
    const p = new URLSearchParams(window.location.search).get('tab');
    return p === 'activity' ? 'activity' : 'objects';
  });

  const [obj, setObj] = useState<{ schema: string; name: string } | undefined>();
  const [timeline, setTimeline] = useState<HistoryRow[]>([]);
  const [tlLoading, setTlLoading] = useState(false);
  const [tlErr, setTlErr] = useState('');
  const [view, setView] = useState<View>(() => {
    const m = new URLSearchParams(window.location.search).get('mode');
    if (m === 'query') return { kind: 'query' };
    if (m === 'schema-compare') return { kind: 'schema_compare' };
    return { kind: 'empty' };
  });
  const [lastHistoryView, setLastHistoryView] = useState<
    Exclude<View, { kind: 'query' } | { kind: 'schema_compare' }>
  >({ kind: 'empty' });
  const [basket, setBasket] = useState<number[]>([]); // max 2 — works across objects
  const isQueryMode = view.kind === 'query';
  const isSchemaCompareMode = view.kind === 'schema_compare';
  const isHistoryMode = !isQueryMode && !isSchemaCompareMode;
  const [sidebarOpen, setSidebarOpen] = useState(true);
  const [fullScreen, setFullScreen] = useState(false);
  const [refreshTick, setRefreshTick] = useState(0);
  const [resetTick, setResetTick] = useState(0);
  const [resetConfirmOpen, setResetConfirmOpen] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [resetErr, setResetErr] = useState('');
  const [autoPoll, setAutoPoll] = useState(false);

  // Sound & Desktop Notification Alerts
  const [soundEnabled, setSoundEnabled] = useState(() => localStorage.getItem('ddl_sound_alerts') === '1');
  const [soundPreset, setSoundPresetState] = useState<SoundPresetId>(() => getSoundPreset());
  const [soundPickerOpen, setSoundPickerOpen] = useState(false);
  const [notifyEnabled, setNotifyEnabled] = useState(() => localStorage.getItem('ddl_desktop_notify') === '1');
  const [liveAlert, setLiveAlert] = useState<{
    id: number;
    kind: 'ddl' | 'data';
    title: string;
    detail: string;
    historyId?: number;
  } | null>(null);
  const lastDdlIdRef = useRef<number | null>(null);
  const lastDataIdRef = useRef<number | null>(null);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const [notifOpen, setNotifOpen] = useState(false);
  const [notifFilter, setNotifFilter] = useState<'all' | 'ddl' | 'data'>('all');
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [selectedNotif, setSelectedNotif] = useState<NotificationItem | null>(null);
  const [notifEntry, setNotifEntry] = useState<Entry | null>(null);
  const [notifPrevEntry, setNotifPrevEntry] = useState<Entry | null>(null);
  const [notifEntryLoading, setNotifEntryLoading] = useState(false);
  const notifRef = useRef<HTMLDivElement>(null);
  const notifReqIdRef = useRef(0);

  const [ignoreModalOpen, setIgnoreModalOpen] = useState(false);
  const [ignoreRuleType, setIgnoreRuleType] = useState<'APP' | 'LOGIN' | 'HOST'>('APP');
  const [ignoreRules, setIgnoreRules] = useState<
    Array<{ ruleType: 'APP' | 'LOGIN' | 'HOST'; pattern: string }>
  >([]);
  const [ignoreSuggestions, setIgnoreSuggestions] = useState<{
    apps: string[];
    logins: string[];
    hosts: string[];
  }>({ apps: [], logins: [], hosts: [] });
  const [ignorePatternInput, setIgnorePatternInput] = useState('');
  const [ignoreBusy, setIgnoreBusy] = useState(false);
  const [ignoreErr, setIgnoreErr] = useState('');

  const openIgnoreRulesModal = async () => {
    setMoreMenuOpen(false);
    setIgnoreErr('');
    setIgnorePatternInput('');
    setIgnoreModalOpen(true);
    setIgnoreBusy(true);
    try {
      const data = await api.ignoredSources();
      setIgnoreRules(data.rules);
      setIgnoreSuggestions(data.suggestions);
    } catch (e) {
      setIgnoreErr(e instanceof Error ? e.message : 'Failed to load ignore rules');
    } finally {
      setIgnoreBusy(false);
    }
  };

  const handleAddIgnoreRule = async (
    ruleType: 'APP' | 'LOGIN' | 'HOST',
    patternRaw: string
  ) => {
    const pattern = patternRaw.trim();
    if (!pattern) return;
    setIgnoreBusy(true);
    setIgnoreErr('');
    try {
      await api.addIgnoredSource(ruleType, pattern);
      setIgnoreRules((prev) =>
        prev.some((r) => r.ruleType === ruleType && r.pattern === pattern)
          ? prev
          : [...prev, { ruleType, pattern }]
      );
      setIgnorePatternInput('');
    } catch (err) {
      setIgnoreErr(err instanceof Error ? err.message : 'Failed to add ignore rule');
    } finally {
      setIgnoreBusy(false);
    }
  };

  const openNotificationDetail = async (n: NotificationItem) => {
    const reqId = ++notifReqIdRef.current;
    setNotifications((prev) =>
      prev.map((x) => (x.id === n.id ? { ...x, read: true } : x))
    );
    setNotifOpen(false);
    setSelectedNotif({ ...n, read: true });
    setNotifEntry(null);
    setNotifPrevEntry(null);
    if (n.kind === 'ddl' && n.historyId) {
      setNotifEntryLoading(true);
      try {
        const entry = await api.entry(n.historyId);
        if (notifReqIdRef.current !== reqId) return;
        setNotifEntry(entry);
        if (entry.PrevHistoryId) {
          try {
            const prev = await api.entry(entry.PrevHistoryId);
            if (notifReqIdRef.current !== reqId) return;
            setNotifPrevEntry(prev);
          } catch {
            if (notifReqIdRef.current === reqId) setNotifPrevEntry(null);
          }
        }
      } catch {
        if (notifReqIdRef.current === reqId) {
          setNotifEntry(null);
          setNotifPrevEntry(null);
        }
      } finally {
        if (notifReqIdRef.current === reqId) setNotifEntryLoading(false);
      }
    } else {
      setNotifEntryLoading(false);
    }
  };

  useEffect(() => {
    if (!moreMenuOpen && !notifOpen) return;
    const onDown = (e: MouseEvent) => {
      if (moreMenuOpen && moreMenuRef.current && !moreMenuRef.current.contains(e.target as Node)) {
        setMoreMenuOpen(false);
      }
      if (notifOpen && notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMoreMenuOpen(false);
        setNotifOpen(false);
      }
    };
    window.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [moreMenuOpen, notifOpen]);

  // Theme support
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = localStorage.getItem('ddl_theme');
    if (saved === 'dark') return 'obsidian';
    if (saved === 'light') return 'porcelain';
    if (saved && THEMES.some((t) => t.id === saved)) return saved as Theme;
    return 'sand';
  });

  // PWA install prompt state
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const [installPrompt, setInstallPrompt] = useState<any>(null);
  const [isStandalone, setIsStandalone] = useState(false);

  // PWA update notification state
  const [hasUpdate, setHasUpdate] = useState(false);
  const [waitingWorker, setWaitingWorker] = useState<ServiceWorker | null>(null);

  useEffect(() => {
    localStorage.setItem('ddl_theme', theme);
    if (theme === 'system') {
      document.documentElement.removeAttribute('data-theme');
    } else {
      document.documentElement.setAttribute('data-theme', theme);
    }
  }, [theme]);

  const toggleTheme = () => {
    setTheme((current) => {
      const idx = THEMES.findIndex((t) => t.id === current);
      return THEMES[(idx + 1) % THEMES.length].id;
    });
  };

  // PWA install & update handlers
  useEffect(() => {
    const checkStandalone =
      window.matchMedia('(display-mode: standalone)').matches ||
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      (window.navigator as any).standalone === true;
    setIsStandalone(checkStandalone);

    const onBeforeInstall = (e: Event) => {
      e.preventDefault();
      setInstallPrompt(e);
    };

    const onAppInstalled = () => {
      setIsStandalone(true);
      setInstallPrompt(null);
    };

    window.addEventListener('beforeinstallprompt', onBeforeInstall);
    window.addEventListener('appinstalled', onAppInstalled);

    // Listen for PWA service worker updates
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.getRegistration().then((reg) => {
        if (!reg) return;

        if (reg.waiting) {
          setWaitingWorker(reg.waiting);
          setHasUpdate(true);
        }

        reg.addEventListener('updatefound', () => {
          const newWorker = reg.installing;
          if (newWorker) {
            newWorker.addEventListener('statechange', () => {
              if (newWorker.state === 'installed' && navigator.serviceWorker.controller) {
                setWaitingWorker(newWorker);
                setHasUpdate(true);
              }
            });
          }
        });
      });

      let refreshing = false;
      navigator.serviceWorker.addEventListener('controllerchange', () => {
        if (!refreshing) {
          refreshing = true;
          window.location.reload();
        }
      });
    }

    return () => {
      window.removeEventListener('beforeinstallprompt', onBeforeInstall);
      window.removeEventListener('appinstalled', onAppInstalled);
    };
  }, []);

  const handleInstallApp = async () => {
    if (!installPrompt) return;
    installPrompt.prompt();
    const result = await installPrompt.userChoice;
    if (result.outcome === 'accepted') {
      setIsStandalone(true);
    }
    setInstallPrompt(null);
  };

  const handleApplyUpdate = () => {
    if (waitingWorker) {
      waitingWorker.postMessage({ type: 'SKIP_WAITING' });
    } else {
      window.location.reload();
    }
  };

  useEffect(() => {
    if (!obj) return;
    let cancelled = false;
    setTlErr('');
    setTlLoading(true);
    api
      .timeline(obj.schema, obj.name)
      .then((rows) => {
        if (!cancelled) setTimeline(rows);
      })
      .catch((e) => {
        if (!cancelled) setTlErr(e.message);
      })
      .finally(() => {
        if (!cancelled) setTlLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [obj, refreshTick]);

  const alertsActive = autoPoll || soundEnabled || notifyEnabled;

  useEffect(() => {
    if (!alertsActive || !currentDb) return;
    const id = setInterval(() => setRefreshTick((t) => t + 1), 15000);
    return () => clearInterval(id);
  }, [alertsActive, currentDb]);

  // Reset alert baselines when active database changes
  useEffect(() => {
    lastDdlIdRef.current = null;
    lastDataIdRef.current = null;
    setLiveAlert(null);
    setNotifications([]);
  }, [currentDb]);

  // Detect new DDL (stored procs, tables, etc.) and Data (UPDATE/DELETE) changes
  useEffect(() => {
    if (!currentDb) return;
    let cancelled = false;

    (async () => {
      const [ddlRes, dataRes] = await Promise.allSettled([
        api.activity({ top: 10 }),
        api.dataHistory({ top: 10 }),
      ]);
      if (cancelled) return;

      const added: NotificationItem[] = [];

      if (ddlRes.status === 'fulfilled' && ddlRes.value.length > 0) {
        const latest = ddlRes.value[0];
        if (lastDdlIdRef.current === null) {
          lastDdlIdRef.current = latest.HistoryId;
        } else if (latest.HistoryId > lastDdlIdRef.current) {
          const newRows = ddlRes.value.filter((r) => r.HistoryId > lastDdlIdRef.current!);
          lastDdlIdRef.current = latest.HistoryId;
          for (const r of newRows) {
            added.push({
              id: `ddl-${r.HistoryId}`,
              kind: 'ddl',
              badge: r.ObjectType || 'DDL',
              title: `${r.SchemaName}.${r.ObjectName}`,
              detail: `${r.EventType.replace(/_/g, ' ')} by ${r.LoginName || 'unknown'}`,
              time: r.EventTime,
              read: false,
              historyId: r.HistoryId,
              ddlRow: r,
            });
          }
          const title = `DDL Change: ${latest.SchemaName}.${latest.ObjectName}`;
          const detail = `${latest.EventType.replace(/_/g, ' ')} (${latest.ObjectType}) by ${latest.LoginName || 'unknown'}${newRows.length > 1 ? ` (+${newRows.length - 1} more)` : ''}`;
          if (soundEnabled) playAlertSound('ddl');
          if (notifyEnabled) {
            showDesktopNotification(title, detail, () => {
              setView({ kind: 'show', id: latest.HistoryId });
            });
          }
          if (soundEnabled || notifyEnabled || autoPoll) {
            setLiveAlert({ id: Date.now(), kind: 'ddl', title, detail, historyId: latest.HistoryId });
          }
        }
      }

      if (dataRes.status === 'fulfilled' && dataRes.value.length > 0) {
        const latest = dataRes.value[0];
        if (lastDataIdRef.current === null) {
          lastDataIdRef.current = latest.DataHistoryId;
        } else if (latest.DataHistoryId > lastDataIdRef.current) {
          const newRows = dataRes.value.filter((r) => r.DataHistoryId > lastDataIdRef.current!);
          lastDataIdRef.current = latest.DataHistoryId;
          for (const r of newRows) {
            added.push({
              id: `data-${r.DataHistoryId}`,
              kind: 'data',
              badge: r.Operation,
              title: `${r.SchemaName}.${r.TableName}`,
              detail: `${r.Operation} by ${r.LoginName || 'unknown'}`,
              time: r.EventTime,
              read: false,
              dataRow: r,
            });
          }
          const title = `Data ${latest.Operation}: ${latest.SchemaName}.${latest.TableName}`;
          const detail = `${newRows.length} row${newRows.length === 1 ? '' : 's'} affected by ${latest.LoginName || 'unknown'}`;
          if (soundEnabled) playAlertSound('data');
          if (notifyEnabled) {
            showDesktopNotification(title, detail, () => {
              setView({ kind: 'query' });
            });
          }
          if (soundEnabled || notifyEnabled || autoPoll) {
            setLiveAlert({ id: Date.now(), kind: 'data', title, detail });
          }
        }
      }

      if (added.length > 0) {
        setNotifications((prev) => {
          const seen = new Set(prev.map((n) => n.id));
          const fresh = added.filter((n) => !seen.has(n.id));
          return [...fresh, ...prev].slice(0, 50);
        });
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [currentDb, refreshTick, autoPoll, soundEnabled, notifyEnabled]);

  // Auto-dismiss in-app alert toast
  useEffect(() => {
    if (!liveAlert) return;
    const t = window.setTimeout(() => setLiveAlert(null), 7000);
    return () => window.clearTimeout(t);
  }, [liveAlert]);

  const toggleSoundAlerts = () => {
    setSoundEnabled((prev) => {
      const next = !prev;
      localStorage.setItem('ddl_sound_alerts', next ? '1' : '0');
      if (next) unlockAudio(true);
      return next;
    });
  };

  const toggleDesktopNotify = async () => {
    if (notifyEnabled) {
      localStorage.setItem('ddl_desktop_notify', '0');
      setNotifyEnabled(false);
      return;
    }
    const perm = await requestNotificationPermission();
    const ok = perm === 'granted';
    localStorage.setItem('ddl_desktop_notify', ok ? '1' : '0');
    setNotifyEnabled(ok);
  };

  // Keyboard navigation: Escape, Ctrl+B (sidebar), Ctrl+K (quick search)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        if (showSplash) {
          dismissSplash();
        } else if (fullScreen) {
          setFullScreen(false);
        }
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
        e.preventDefault();
        setSidebarOpen((v) => !v);
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSidebarOpen(true);
        setTab('objects');
        requestAnimationFrame(() => {
          const input = document.querySelector<HTMLInputElement>('.input-search');
          input?.focus();
          input?.select();
        });
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [fullScreen, showSplash]);

  const selectObject = (o: ObjectRow) => {
    setObj({ schema: o.SchemaName, name: o.ObjectName });
    setView({ kind: 'empty' });
  };

  const toggle = (id: number) =>
    setBasket((b) => (b.includes(id) ? b.filter((x) => x !== id) : [...b, id].slice(-2)));

  const open = (id: number, asFullScreen = false) => {
    setView({ kind: 'show', id });
    if (asFullScreen) setFullScreen(true);
  };

  const compare = () => {
    if (basket.length !== 2) return;
    // older (smaller id) on the left, newer on the right
    const [a, b] = [...basket].sort((x, y) => x - y);
    setView({ kind: 'compare', a, b });
    // Automatically switch to full screen for maximum comparison width
    setFullScreen(true);
  };

  const closeDiff = () => {
    setFullScreen(false);
    setView({ kind: 'empty' });
  };

  const handleDiffExecuted = async () => {
    if (obj) {
      try {
        const tl = await api.timeline(obj.schema, obj.name);
        setTimeline(tl);
        if (tl.length > 0) {
          setView({ kind: 'show', id: tl[0].HistoryId });
        }
      } catch (e) {
        console.error('Failed to reload timeline after execution:', e);
      }
    }
  };

  const switchMode = (mode: 'history' | 'query' | 'schema_compare') => {
    setFullScreen(false);
    const changed =
      (mode === 'query' && view.kind !== 'query') ||
      (mode === 'schema_compare' && view.kind !== 'schema_compare') ||
      (mode === 'history' && (view.kind === 'query' || view.kind === 'schema_compare'));
    if (changed) playToggleSound();

    if (mode === 'query') {
      if (view.kind !== 'query') {
        if (view.kind !== 'schema_compare') setLastHistoryView(view);
        setView({ kind: 'query' });
      }
    } else if (mode === 'schema_compare') {
      if (view.kind !== 'schema_compare') {
        if (view.kind !== 'query') setLastHistoryView(view);
        setView({ kind: 'schema_compare' });
      }
    } else {
      setView(lastHistoryView);
    }
  };

  const activeId = view.kind === 'show' ? view.id : undefined;

  return (
    <div className="app-shell">
      {/* Animated Startup Splash Screen */}
      {showSplash && <SplashScreen fading={splashFading} onDismiss={dismissSplash} />}

      {/* Database Selector (Shown after splash screen or via switch button) */}
      <AnimatePresence>
        {!showSplash && showDbSelector && (
          <DatabaseSelector
            currentDb={currentDb}
            canClose={Boolean(currentDb)}
            onSelect={handleSelectDb}
            onClose={() => setShowDbSelector(false)}
          />
        )}
      </AnimatePresence>

      {/* PWA Update Banner */}
      {hasUpdate && (
        <div className="pwa-update-bar">
          <span>⚡ A new version is available!</span>
          <button onClick={handleApplyUpdate} className="btn-update-pwa">
            Update &amp; Reload
          </button>
        </div>
      )}

      <header className="app-header">
        <div className="brand-group">
          <button
            className="btn-icon sidebar-toggle"
            onClick={() => setSidebarOpen((v) => !v)}
            title={sidebarOpen ? 'Collapse sidebar' : 'Expand sidebar'}
            aria-label="Toggle sidebar"
          >
            <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <rect x="3" y="3" width="18" height="18" rx="2" ry="2" />
              <line x1="9" y1="3" x2="9" y2="21" />
            </svg>
          </button>

          <div className="logo-badge">
            <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <ellipse cx="10" cy="6" rx="7" ry="2.6" />
              <path d="M3 6v10c0 1.44 3.13 2.6 7 2.6.8 0 1.56-.05 2.27-.14" />
              <path d="M3 11c0 1.44 3.13 2.6 7 2.6 1.25 0 2.43-.12 3.45-.34" />
              <path d="M17 6v4.2" />
              <path d="M11.5 16.5c1.5-2.6 3.5-3.9 5.5-3.9s4 1.3 5.5 3.9c-1.5 2.6-3.5 3.9-5.5 3.9s-4-1.3-5.5-3.9Z" />
              <circle cx="17" cy="16.5" r="1.5" fill="currentColor" stroke="none" />
            </svg>
          </div>

          <div className="title-block">
            <h1 className="app-title">SQL HawkEye</h1>
          </div>

          <span className="header-sep" aria-hidden="true">/</span>

          <button
            className="btn-db-selector"
            onClick={() => setShowDbSelector(true)}
            title="Switch database"
            aria-label="Switch database"
          >
            <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
              <ellipse cx="12" cy="5" rx="9" ry="3" />
              <path d="M21 12c0 1.66-4 3-9 3s-9-1.34-9-3" />
              <path d="M3 5v14c0 1.66 4 3 9 3s9-1.34 9-3V5" />
            </svg>
            <span className="btn-db-name">{currentDb || 'Select DB'}</span>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" className="btn-db-caret">
              <polyline points="6 9 12 15 18 9" />
            </svg>
          </button>

          {/* App Mode Switcher: DDL History <-> SQL Query <-> Schema Compare */}
          <div className="mode-switcher" role="tablist" aria-label="Workspace mode">
            <button
              type="button"
              role="tab"
              aria-selected={isHistoryMode}
              className={`mode-switch-btn ${isHistoryMode ? 'active' : ''}`}
              onClick={() => switchMode('history')}
              title="Switch to DDL History & Diff Viewer"
            >
              {isHistoryMode && (
                <motion.span
                  layoutId="app-mode-pill"
                  className="mode-switch-pill"
                  transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                />
              )}
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" style={{ position: 'relative', zIndex: 1 }}>
                <circle cx="12" cy="12" r="9" />
                <polyline points="12 7 12 12 15 15" />
              </svg>
              <span style={{ position: 'relative', zIndex: 1 }}>DDL History</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isQueryMode}
              className={`mode-switch-btn ${isQueryMode ? 'active' : ''}`}
              onClick={() => switchMode('query')}
              title="Switch to SQL Query Console"
            >
              {isQueryMode && (
                <motion.span
                  layoutId="app-mode-pill"
                  className="mode-switch-pill"
                  transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                />
              )}
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" style={{ position: 'relative', zIndex: 1 }}>
                <polyline points="4 17 10 11 4 5" />
                <line x1="12" y1="19" x2="20" y2="19" />
              </svg>
              <span style={{ position: 'relative', zIndex: 1 }}>SQL Query</span>
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={isSchemaCompareMode}
              className={`mode-switch-btn ${isSchemaCompareMode ? 'active' : ''}`}
              onClick={() => switchMode('schema_compare')}
              title="Compare Prod Schema (Fixed) vs DEV/QA Schema"
            >
              {isSchemaCompareMode && (
                <motion.span
                  layoutId="app-mode-pill"
                  className="mode-switch-pill"
                  transition={{ type: 'spring', stiffness: 450, damping: 32 }}
                />
              )}
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" style={{ position: 'relative', zIndex: 1 }}>
                <path d="M16 3h5v5" />
                <path d="M8 3H3v5" />
                <path d="M12 22v-8.3a4 4 0 0 0-1.172-2.872L3 3" />
                <path d="m15 9 6-6" />
              </svg>
              <span style={{ position: 'relative', zIndex: 1 }}>Schema Compare</span>
            </button>
          </div>
        </div>

        <div className="spacer header-walker-spacer">
          <Suspense fallback={null}>
            <HeaderWalker3D />
          </Suspense>
        </div>

        <div className="header-actions">
          {/* Basket Compare Controls & Refresh (DDL History mode only) */}
          <AnimatePresence initial={false}>
            {isHistoryMode && (
              <motion.div
                key="history-header-controls"
                className="header-mode-actions"
                initial={{ opacity: 0, scale: 0.96 }}
                animate={{ opacity: 1, scale: 1 }}
                exit={{ opacity: 0, scale: 0.96 }}
                transition={{ duration: 0.16, ease: [0.22, 1, 0.36, 1] }}
              >
                <div className={`basket-pill ${basket.length === 2 ? 'ready' : ''}`} style={{ position: 'relative', overflow: 'hidden' }}>
            {basket.length === 2 && (
              <BorderBeam duration={4.5} borderWidth={1.5} />
            )}
            {basket.length === 0 && <span className="basket-hint">Select 2 to compare</span>}
            {basket.length === 1 && (
              <motion.span
                className="chip"
                initial={{ scale: 0.8, opacity: 0 }}
                animate={{ scale: 1, opacity: 1 }}
                transition={{ type: 'spring', stiffness: 450, damping: 24 }}
              >
                #{basket[0]}
                <button onClick={() => toggle(basket[0])} aria-label="Remove version">×</button>
              </motion.span>
            )}
            {basket.length === 2 && (
              <>
                <motion.span
                  className="chip"
                  initial={{ scale: 0.8, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ type: 'spring', stiffness: 450, damping: 24 }}
                >
                  #{basket[0]}
                  <button onClick={() => toggle(basket[0])} aria-label="Remove version">×</button>
                </motion.span>
                <span className="basket-vs">vs</span>
                <motion.span
                  className="chip"
                  initial={{ scale: 0.8, opacity: 0 }}
                  animate={{ scale: 1, opacity: 1 }}
                  transition={{ type: 'spring', stiffness: 450, damping: 24 }}
                >
                  #{basket[1]}
                  <button onClick={() => toggle(basket[1])} aria-label="Remove version">×</button>
                </motion.span>
              </>
            )}
            <button
              className="btn-compare"
              disabled={basket.length !== 2}
              onClick={compare}
              title={basket.length === 2 ? 'Compare selected versions (Full Screen)' : 'Select two versions to compare'}
            >
              Compare
            </button>
            {basket.length > 0 && (
              <button className="btn-clear" onClick={() => setBasket([])} title="Clear comparison selection">
                Clear
              </button>
            )}
                </div>

                {/* Manual Refresh */}
                <div className="refresh-controls">
                  <button
                    type="button"
                    className="btn-refresh"
                    onClick={() => setRefreshTick((t) => t + 1)}
                    title="Refresh objects, activity & timeline now"
                    aria-label="Refresh now"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                      <polyline points="23 4 23 10 17 10" />
                      <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10" />
                    </svg>
                    <span>Refresh</span>
                  </button>
                </div>
              </motion.div>
            )}
          </AnimatePresence>

          {/* Theme picker */}
          <ThemePicker theme={theme} onChange={setTheme} />

          {/* Notification Panel Bell */}
          <div className="header-more-wrap" ref={notifRef}>
            <button
              type="button"
              className={`btn-alert-toggle icon-only notif-trigger ${notifOpen ? 'active' : ''}`}
              onClick={() => setNotifOpen((v) => !v)}
              title="Notifications"
              aria-label="Open notifications panel"
              aria-expanded={notifOpen}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                <path d="M13.73 21a2 2 0 0 1-3.46 0" />
              </svg>
              {notifications.some((n) => !n.read) && (
                <span className="notif-badge">
                  {notifications.filter((n) => !n.read).length > 9
                    ? '9+'
                    : notifications.filter((n) => !n.read).length}
                </span>
              )}
            </button>

            <AnimatePresence>
              {notifOpen && (
                <motion.div
                  className="notif-popover"
                  initial={{ opacity: 0, y: 6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.97 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                >
                  <div className="notif-popover-header">
                    <span className="notif-popover-title">Notifications</span>
                    <div className="notif-popover-actions">
                      {notifications.some((n) => !n.read) && (
                        <button
                          type="button"
                          className="btn-text-reset"
                          onClick={() => setNotifications((prev) => prev.map((n) => ({ ...n, read: true })))}
                        >
                          Mark all read
                        </button>
                      )}
                      {notifications.length > 0 && (
                        <button
                          type="button"
                          className="btn-text-reset"
                          onClick={() => setNotifications([])}
                        >
                          Clear
                        </button>
                      )}
                    </div>
                  </div>

                  <div className="notif-filter-tabs">
                    {(['all', 'ddl', 'data'] as const).map((f) => (
                      <button
                        key={f}
                        type="button"
                        className={`notif-filter-btn ${notifFilter === f ? 'active' : ''}`}
                        onClick={() => setNotifFilter(f)}
                      >
                        {f === 'all' ? 'All' : f === 'ddl' ? 'DDL' : 'Data'}
                      </button>
                    ))}
                  </div>

                  <div className="notif-list">
                    {notifications.filter((n) => notifFilter === 'all' || n.kind === notifFilter).length === 0 ? (
                      <div className="notif-empty">
                        No notifications yet. Enable Auto Refresh or Sound in ⋮ to monitor live changes.
                      </div>
                    ) : (
                      notifications
                        .filter((n) => notifFilter === 'all' || n.kind === notifFilter)
                        .map((n) => (
                          <button
                            key={n.id}
                            type="button"
                            className={`notif-item ${n.read ? 'read' : 'unread'}`}
                            onClick={() => openNotificationDetail(n)}
                          >
                            <div className="notif-item-top">
                              <span className={`notif-kind-pill ${n.kind}`}>{n.badge}</span>
                              <span className="notif-item-title">{n.title}</span>
                              {!n.read && <span className="notif-unread-dot" />}
                            </div>
                            <div className="notif-item-meta">
                              <span>{n.detail}</span>
                              <span>{fmtRelative(n.time)}</span>
                            </div>
                          </button>
                        ))
                    )}
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          {/* Three-dot More Menu at the end (Auto 15s, Sound Alerts, Desktop Notifications, Install) */}
          <div className="header-more-wrap" ref={moreMenuRef}>
            <button
              type="button"
              className={`btn-alert-toggle icon-only ${moreMenuOpen || autoPoll || soundEnabled || notifyEnabled ? 'active' : ''}`}
              onClick={() => setMoreMenuOpen((v) => !v)}
              title="More options (Auto 15s, Sound & Desktop Alerts)"
              aria-label="More options"
              aria-expanded={moreMenuOpen}
              aria-haspopup="menu"
            >
              <svg width="15" height="15" viewBox="0 0 24 24" fill="currentColor">
                <circle cx="12" cy="5" r="2" />
                <circle cx="12" cy="12" r="2" />
                <circle cx="12" cy="19" r="2" />
              </svg>
            </button>

            <AnimatePresence>
              {moreMenuOpen && (
                <motion.div
                  className="header-more-popover"
                  role="menu"
                  initial={{ opacity: 0, y: 6, scale: 0.96 }}
                  animate={{ opacity: 1, y: 0, scale: 1 }}
                  exit={{ opacity: 0, y: 4, scale: 0.97 }}
                  transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                >
                  <div className="header-more-title">Live Sync &amp; Alerts</div>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={autoPoll}
                    className={`header-more-item ${autoPoll ? 'active' : ''}`}
                    onClick={() => setAutoPoll((v) => !v)}
                  >
                    <span className="header-more-label">
                      <span className={`autopoll-dot ${autoPoll ? 'on' : ''}`} />
                      <span>Auto Refresh (15s)</span>
                    </span>
                    <span className={`header-more-pill ${autoPoll ? 'on' : ''}`}>
                      {autoPoll ? 'ON' : 'OFF'}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={soundEnabled}
                    className={`header-more-item ${soundEnabled ? 'active' : ''}`}
                    onClick={toggleSoundAlerts}
                  >
                    <span className="header-more-label">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5" />
                        <path d="M15.54 8.46a5 5 0 0 1 0 7.07" />
                      </svg>
                      <span>Sound Alerts (15s)</span>
                    </span>
                    <span className={`header-more-pill ${soundEnabled ? 'on' : ''}`}>
                      {soundEnabled ? 'ON' : 'OFF'}
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitemcheckbox"
                    aria-checked={notifyEnabled}
                    className={`header-more-item ${notifyEnabled ? 'active' : ''}`}
                    onClick={toggleDesktopNotify}
                  >
                    <span className="header-more-label">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M18 8A6 6 0 0 0 6 8c0 7-3 9-3 9h18s-3-2-3-9" />
                        <path d="M13.73 21a2 2 0 0 1-3.46 0" />
                      </svg>
                      <span>Desktop Notifications</span>
                    </span>
                    <span className={`header-more-pill ${notifyEnabled ? 'on' : ''}`}>
                      {notifyEnabled ? 'ON' : 'OFF'}
                    </span>
                  </button>

                  <div className="header-more-divider" />
                  <button
                    type="button"
                    className="header-more-item"
                    aria-expanded={soundPickerOpen}
                    onClick={() => setSoundPickerOpen((v) => !v)}
                  >
                    <span className="header-more-label">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M9 18V5l12-2v13" />
                        <circle cx="6" cy="18" r="3" />
                        <circle cx="18" cy="16" r="3" />
                      </svg>
                      <span>Alert Tone</span>
                    </span>
                    <span className="header-more-value">
                      <span>{SOUND_PRESETS.find((p) => p.id === soundPreset)?.label ?? soundPreset}</span>
                      <svg
                        width="12"
                        height="12"
                        viewBox="0 0 24 24"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2.2"
                        style={{
                          transform: soundPickerOpen ? 'rotate(180deg)' : 'none',
                          transition: 'transform 0.15s ease',
                        }}
                      >
                        <polyline points="6 9 12 15 18 9" />
                      </svg>
                    </span>
                  </button>
                  {soundPickerOpen && (
                    <div className="sound-preset-list">
                      {SOUND_PRESETS.map((p) => {
                        const active = soundPreset === p.id;
                        return (
                          <button
                            key={p.id}
                            type="button"
                            className={`sound-preset-btn ${active ? 'active' : ''}`}
                            onClick={() => {
                              setSoundPreset(p.id);
                              setSoundPresetState(p.id);
                              previewAlertSound(p.id);
                            }}
                          >
                            <span>▶ {p.label}</span>
                            {active && <span className="sound-preset-check">✓</span>}
                          </button>
                        );
                      })}
                    </div>
                  )}

                  {installPrompt && !isStandalone && (
                    <>
                      <div className="header-more-divider" />
                      <button
                        type="button"
                        role="menuitem"
                        className="header-more-item"
                        onClick={() => {
                          setMoreMenuOpen(false);
                          handleInstallApp();
                        }}
                      >
                        <span className="header-more-label">
                          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                            <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                            <polyline points="7 10 12 15 17 10" />
                            <line x1="12" y1="15" x2="12" y2="3" />
                          </svg>
                          <span>Install Desktop App</span>
                        </span>
                      </button>
                    </>
                  )}

                  <div className="header-more-divider" />
                  <button
                    type="button"
                    role="menuitem"
                    className="header-more-item"
                    onClick={openIgnoreRulesModal}
                  >
                    <span className="header-more-label">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2" />
                        <circle cx="8.5" cy="7" r="4" />
                        <line x1="18" y1="8" x2="23" y2="13" />
                        <line x1="23" y1="8" x2="18" y2="13" />
                      </svg>
                      <span>Ignore Rules (Portal)…</span>
                    </span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="header-more-item danger"
                    onClick={() => {
                      setMoreMenuOpen(false);
                      setResetErr('');
                      setResetConfirmOpen(true);
                    }}
                  >
                    <span className="header-more-label">
                      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2">
                        <polyline points="3 6 5 6 21 6" />
                        <path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6" />
                        <path d="M10 11v6" />
                        <path d="M14 11v6" />
                      </svg>
                      <span>Reset All History…</span>
                    </span>
                  </button>
                </motion.div>
              )}
            </AnimatePresence>
          </div>
        </div>
      </header>

      <div className="app-body">
        <AnimatePresence mode="wait" initial={false}>
          {isSchemaCompareMode ? (
            <motion.div
              key="mode-schema-compare"
              className="app-mode-pane"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            >
              <SchemaCompareView />
            </motion.div>
          ) : isQueryMode ? (
            <motion.div
              key="mode-query"
              className="app-mode-pane"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            >
              <QueryConsole
                currentDb={currentDb}
                sidebarOpen={sidebarOpen}
                fullScreen={fullScreen}
                onToggleFullScreen={() => setFullScreen((f) => !f)}
                onClose={() => switchMode('history')}
                onDataOrDdlChange={() => setRefreshTick((t) => t + 1)}
                resetTick={resetTick}
              />
            </motion.div>
          ) : (
            <motion.div
              key="mode-history"
              className="app-mode-pane"
              initial={{ opacity: 0, y: 6 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.18, ease: [0.22, 1, 0.36, 1] }}
            >
        <AnimatePresence initial={false}>
          {sidebarOpen && (
            <motion.aside
              className="app-aside"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 320, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ duration: 0.42, ease: [0.16, 1, 0.3, 1] }}
            >
              <div className="app-aside-inner">
              <nav className="tab-nav">
                <button
                  className={`tab-btn ${tab === 'objects' ? 'active' : ''}`}
                  onClick={() => setTab('objects')}
                >
                  {tab === 'objects' && (
                    <motion.span
                      layoutId="active-tab-pill"
                      className="tab-active-pill"
                      transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                    />
                  )}
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ position: 'relative', zIndex: 1 }}>
                    <path d="M21 16V8a2 2 0 0 0-1-1.73l-7-4a2 2 0 0 0-2 0l-7 4A2 2 0 0 0 3 8v8a2 2 0 0 0 1 1.73l7 4a2 2 0 0 0 2 0l7-4A2 2 0 0 0 21 16z" />
                  </svg>
                  <span style={{ position: 'relative', zIndex: 1 }}>Objects</span>
                </button>
                <button
                  className={`tab-btn ${tab === 'activity' ? 'active' : ''}`}
                  onClick={() => setTab('activity')}
                >
                  {tab === 'activity' && (
                    <motion.span
                      layoutId="active-tab-pill"
                      className="tab-active-pill"
                      transition={{ type: 'spring', stiffness: 420, damping: 30 }}
                    />
                  )}
                  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ position: 'relative', zIndex: 1 }}>
                    <polyline points="22 12 18 12 15 21 9 3 6 12 2 12" />
                  </svg>
                  <span style={{ position: 'relative', zIndex: 1 }}>Activity Feed</span>
                </button>
              </nav>

              <div className="aside-content">
                {tab === 'objects' ? (
                  <ObjectList key={currentDb} selected={obj} onSelect={selectObject} refreshTick={refreshTick} />
                ) : (
                  <ActivityFeed key={currentDb} activeId={activeId} basket={basket} onOpen={open} onToggle={toggle} refreshTick={refreshTick} />
                )}
              </div>
              </div>
            </motion.aside>
          )}
        </AnimatePresence>

        <AnimatePresence initial={false}>
          {tab === 'objects' && obj && (
            <motion.section
              className="timeline-pane"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: 320, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={{ type: 'spring', stiffness: 320, damping: 32 }}
            >
              <div className="timeline-header">
                <div className="timeline-title-group">
                  <span className="timeline-label">History Timeline</span>
                  <h2 className="timeline-target">
                    {obj.schema && <span className="schema-prefix">{obj.schema}.</span>}
                    {obj.name}
                  </h2>
                </div>
                <button
                  className="btn-icon btn-close-timeline"
                  onClick={() => setObj(undefined)}
                  title="Close timeline"
                >
                  ✕
                </button>
              </div>

              {tlLoading && (
                <div className="timeline-loading pad">
                  <div className="spinner small" />
                  <span>Loading timeline…</span>
                </div>
              )}
              {tlErr && <div className="error-box pad">{tlErr}</div>}

              <SmoothScroll className="timeline-scroll" lerp={0.14} showProgress>
                <EntryList
                  rows={timeline}
                  showObject={false}
                  activeId={activeId}
                  basket={basket}
                  onOpen={open}
                  onToggle={toggle}
                />
              </SmoothScroll>
            </motion.section>
          )}
        </AnimatePresence>

        <main className="main-viewer">
          {view.kind === 'empty' && (
            <div className="empty-welcome">
              <InteractiveGrid />
              <motion.div
                initial={{ opacity: 0, y: 18, scale: 0.97 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                transition={{ type: 'spring', stiffness: 260, damping: 24 }}
                style={{ position: 'relative', zIndex: 1, width: '100%', maxWidth: 740 }}
              >
                <SpotlightCard className="welcome-card" hoverLift={false} spotlightColor="var(--accent-subtle)">
                  <BorderBeam duration={11} borderWidth={1.25} />
                  <Suspense fallback={<div style={{ width: 220, height: 220 }} />}>
                    <Chronicle3D size={220} showBubble />
                  </Suspense>
                  <h3><ShimmerText>SQL HawkEye</ShimmerText></h3>
                  <p className="welcome-desc">
                    Select an object or view global activity to inspect change history and compare versions.
                  </p>

                  <div className="welcome-features">
                    <SpotlightCard className="feature-item" spotlightColor="rgba(99, 102, 241, 0.1)">
                      <span className="feature-badge">1</span>
                      <div>
                        <b>Select an Object:</b> Click any stored procedure, table, or view from the list to view its version timeline.
                      </div>
                    </SpotlightCard>
                    <SpotlightCard className="feature-item" spotlightColor="rgba(14, 165, 233, 0.1)">
                      <span className="feature-badge">2</span>
                      <div>
                        <b>Inspect Changes:</b> Click any version to diff against its previous version.
                      </div>
                    </SpotlightCard>
                    <SpotlightCard className="feature-item" spotlightColor="rgba(99, 102, 241, 0.1)">
                      <span className="feature-badge">3</span>
                      <div>
                        <b>Arbitrary Comparison:</b> Tick checkboxes on any two entries and click <b>Compare</b> for an expansive full-screen side-by-side diff.
                      </div>
                    </SpotlightCard>
                  </div>
                </SpotlightCard>
              </motion.div>
            </div>
          )}

          {view.kind === 'show' && (
            <DiffView
              key={`s${view.id}`}
              leftId={null}
              rightId={view.id}
              mode="show"
              fullScreen={fullScreen}
              onToggleFullScreen={() => setFullScreen((f) => !f)}
              onClose={closeDiff}
              onExecuted={handleDiffExecuted}
            />
          )}

          {view.kind === 'compare' && (
            <DiffView
              key={`c${view.a}-${view.b}`}
              leftId={view.a}
              rightId={view.b}
              mode="compare"
              fullScreen={fullScreen}
              onToggleFullScreen={() => setFullScreen((f) => !f)}
              onClose={closeDiff}
              onExecuted={handleDiffExecuted}
            />
          )}
        </main>
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Live Change Alert Toast */}
      <AnimatePresence>
        {liveAlert && (
          <motion.div
            key={liveAlert.id}
            className={`live-alert-toast ${liveAlert.kind}`}
            initial={{ opacity: 0, y: 18, scale: 0.96 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            exit={{ opacity: 0, y: 12, scale: 0.96 }}
            transition={{ duration: 0.2 }}
          >
            <div
              className="live-alert-body"
              onClick={() => {
                if (liveAlert.kind === 'ddl' && liveAlert.historyId) {
                  setView({ kind: 'show', id: liveAlert.historyId });
                } else if (liveAlert.kind === 'data') {
                  setView({ kind: 'query' });
                }
                setLiveAlert(null);
              }}
              title="Click to inspect change"
            >
              <strong>{liveAlert.title}</strong>
              <span>{liveAlert.detail}</span>
            </div>
            <button
              type="button"
              className="btn-icon live-alert-close"
              onClick={() => setLiveAlert(null)}
              aria-label="Dismiss notification"
            >
              ✕
            </button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Desktop IDE-style Status Bar */}
      <footer className="app-status-bar">
        <div className="status-left">
          <span className="status-item status-conn" title="Connected to SQL Server">
            <span className="status-dot-online" />
            <span>SQL Server</span>
          </span>
          <button
            type="button"
            className="status-item status-btn"
            onClick={() => setShowDbSelector(true)}
            title="Switch active database"
          >
            <span>DB: <b>{currentDb || 'None'}</b></span>
          </button>
          {obj && (
            <span className="status-item status-obj">
              <span>{obj.schema}.{obj.name}</span>
              {timeline.length > 0 && <span className="status-muted">• {timeline.length} versions</span>}
            </span>
          )}
        </div>

        <div className="status-right">
          <span className="status-item status-shortcuts">
            <kbd>Ctrl+K</kbd> Search
            <span className="status-sep">•</span>
            <kbd>Ctrl+B</kbd> Sidebar
            <span className="status-sep">•</span>
            <kbd>N</kbd>/<kbd>P</kbd> Diffs
          </span>
          <span className="status-item status-mode">
            {isStandalone ? 'Desktop PWA' : 'Web App'}
          </span>
          <button
            type="button"
            className="status-item status-btn"
            onClick={toggleTheme}
            title="Switch theme"
          >
            Theme: <b>{theme}</b>
          </button>
        </div>
      </footer>

      {resetConfirmOpen && (
        <div
          className="exec-modal-backdrop"
          onClick={() => !resetting && setResetConfirmOpen(false)}
        >
          <div
            className="exec-modal-dialog reset-confirm-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="reset-history-title"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="exec-modal-header">
              <div className="exec-header-title">
                <span className="exec-icon" aria-hidden="true">🗑️</span>
                <div>
                  <h3 id="reset-history-title" style={{ margin: 0 }}>Reset All History</h3>
                  <p style={{ margin: '4px 0 0', fontSize: 13, opacity: 0.78 }}>
                    Database: <b>{currentDb || 'Default'}</b>
                  </p>
                </div>
              </div>
            </div>
            <div style={{ padding: '18px 24px', fontSize: 13.5, lineHeight: 1.55 }}>
              <p style={{ margin: '0 0 10px' }}>
                This will permanently clear all recorded rows in <code>audit.DdlHistory</code> and{' '}
                <code>audit.DataHistory</code>, plus clear notifications, local query history, and
                current selection, then refresh everything.
              </p>
              {resetErr && <div className="error-box">{resetErr}</div>}
            </div>
            <div className="reset-confirm-actions">
              <button
                type="button"
                className="btn-secondary"
                disabled={resetting}
                onClick={() => setResetConfirmOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn-danger"
                disabled={resetting}
                onClick={async () => {
                  setResetting(true);
                  setResetErr('');
                  try {
                    await api.resetAllHistory();
                    localStorage.removeItem('sql_chronicle_query_history');
                    lastDdlIdRef.current = null;
                    lastDataIdRef.current = null;
                    setNotifications([]);
                    setLiveAlert(null);
                    setObj(undefined);
                    setTimeline([]);
                    setBasket([]);
                    setView({ kind: 'empty' });
                    setResetTick((t) => t + 1);
                    setRefreshTick((t) => t + 1);
                    setResetConfirmOpen(false);
                  } catch (e) {
                    setResetErr(e instanceof Error ? e.message : 'Failed to reset history');
                  } finally {
                    setResetting(false);
                  }
                }}
              >
                {resetting ? 'Clearing…' : 'Clear All History'}
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Ignore Rules Modal */}
      {ignoreModalOpen && (
        <div
          className="exec-modal-backdrop"
          onClick={() => !ignoreBusy && setIgnoreModalOpen(false)}
        >
          <div
            className="exec-modal-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="ignore-rules-title"
            style={{ maxWidth: 540 }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="exec-modal-header">
              <div className="exec-header-title">
                <div>
                  <h3 id="ignore-rules-title" style={{ margin: 0 }}>
                    Ignore Portal &amp; App Changes
                  </h3>
                  <p style={{ margin: '4px 0 0', fontSize: 13, opacity: 0.78 }}>
                    Database: <b>{currentDb || 'Default'}</b>
                  </p>
                </div>
              </div>
            </div>
            <div style={{ padding: '16px 24px', fontSize: 13, lineHeight: 1.5 }}>
              <p style={{ margin: '0 0 12px', opacity: 0.85 }}>
                Stop saving history or sending notifications for queries coming from your portal or
                background apps. Pick one below or type a name (<code>%</code> wildcard supported).
              </p>

              <div style={{ display: 'flex', gap: 6, marginBottom: 10 }}>
                {(['APP', 'LOGIN', 'HOST'] as const).map((t) => {
                  const active = ignoreRuleType === t;
                  const label =
                    t === 'APP' ? 'By App / Portal' : t === 'LOGIN' ? 'By DB User' : 'By Computer';
                  return (
                    <button
                      key={t}
                      type="button"
                      className={active ? 'btn-primary' : 'btn-secondary'}
                      style={{ padding: '5px 12px', fontSize: 12.5 }}
                      onClick={() => {
                        setIgnoreRuleType(t);
                        setIgnorePatternInput('');
                      }}
                    >
                      {label}
                    </button>
                  );
                })}
              </div>

              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void handleAddIgnoreRule(ignoreRuleType, ignorePatternInput);
                }}
                style={{ display: 'flex', gap: 8, marginBottom: 12 }}
              >
                <input
                  type="text"
                  placeholder={
                    ignoreRuleType === 'APP'
                      ? 'Type app name (e.g. node-mssql, Portal, %Portal%)'
                      : ignoreRuleType === 'LOGIN'
                        ? 'Type DB user login (e.g. portal_user)'
                        : 'Type server/computer name (e.g. PORTAL-SERVER)'
                  }
                  value={ignorePatternInput}
                  onChange={(e) => setIgnorePatternInput(e.target.value)}
                  disabled={ignoreBusy}
                  style={{ flex: 1, padding: '6px 10px', fontSize: 13 }}
                />
                <button
                  type="submit"
                  className="btn-primary"
                  disabled={ignoreBusy || !ignorePatternInput.trim()}
                >
                  Ignore
                </button>
              </form>

              {(() => {
                const rawList =
                  ignoreRuleType === 'APP'
                    ? ignoreSuggestions.apps
                    : ignoreRuleType === 'LOGIN'
                      ? ignoreSuggestions.logins
                      : ignoreSuggestions.hosts;
                const available = rawList.filter(
                  (v) => !ignoreRules.some((r) => r.ruleType === ignoreRuleType && r.pattern === v)
                );
                if (available.length === 0) return null;
                const describeChip = (val: string) => {
                  if (ignoreRuleType !== 'APP') return '';
                  const lower = val.toLowerCase();
                  if (lower.includes('management studio')) return 'SSMS';
                  if (lower === 'sqlhawkeye' || lower === 'ddlhistoryviewer') return 'This tool';
                  if (lower.includes('node-mssql')) return 'Node.js / Portal';
                  if (lower.includes('sqlclient')) return '.NET / Portal';
                  if (lower.includes('jdbc')) return 'Java / Portal';
                  return '';
                };
                return (
                  <div style={{ marginBottom: 14 }}>
                    <div style={{ fontSize: 11.5, opacity: 0.78, marginBottom: 6 }}>
                      {ignoreRuleType === 'APP'
                        ? 'Detected apps (click your portal app to stop its notifications — keep SSMS):'
                        : ignoreRuleType === 'LOGIN'
                          ? 'Detected DB users (click to ignore):'
                          : 'Detected computers (click only if it is a separate portal server):'}
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, maxHeight: 96, overflowY: 'auto' }}>
                      {available.map((val) => {
                        const hint = describeChip(val);
                        return (
                          <button
                            key={val}
                            type="button"
                            className="btn-secondary"
                            disabled={ignoreBusy}
                            style={{ padding: '4px 10px', fontSize: 12 }}
                            onClick={() => void handleAddIgnoreRule(ignoreRuleType, val)}
                            title={`Click to ignore: ${val}`}
                          >
                            + {val}
                            {hint ? ` (${hint})` : ''}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                );
              })()}

              {ignoreErr && (
                <div className="error-box" style={{ marginBottom: 10 }}>
                  {ignoreErr}
                </div>
              )}

              <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                Active Rules ({ignoreRules.length})
              </div>
              {ignoreRules.length === 0 ? (
                <div style={{ opacity: 0.72, fontSize: 12.5 }}>
                  No ignore rules configured.
                </div>
              ) : (
                <div
                  style={{
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    maxHeight: 190,
                    overflowY: 'auto',
                  }}
                >
                  {ignoreRules.map((r) => (
                    <div
                      key={`${r.ruleType}:${r.pattern}`}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'space-between',
                        gap: 8,
                        padding: '6px 10px',
                        borderRadius: 6,
                        border: '1px solid var(--border)',
                        background: 'var(--surface-2, var(--bg-elevated))',
                      }}
                    >
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                        <span
                          style={{
                            fontSize: 10.5,
                            fontWeight: 700,
                            padding: '2px 6px',
                            borderRadius: 4,
                            border: '1px solid var(--border)',
                            opacity: 0.85,
                          }}
                        >
                          {r.ruleType}
                        </span>
                        <code style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>
                          {r.pattern}
                        </code>
                      </div>
                      <button
                        type="button"
                        className="btn-text-reset"
                        disabled={ignoreBusy}
                        onClick={async () => {
                          setIgnoreBusy(true);
                          setIgnoreErr('');
                          try {
                            await api.removeIgnoredSource(r.ruleType, r.pattern);
                            setIgnoreRules((prev) =>
                              prev.filter(
                                (x) => !(x.ruleType === r.ruleType && x.pattern === r.pattern)
                              )
                            );
                          } catch (err) {
                            setIgnoreErr(
                              err instanceof Error ? err.message : 'Failed to remove rule'
                            );
                          } finally {
                            setIgnoreBusy(false);
                          }
                        }}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
            <div className="reset-confirm-actions">
              <button
                type="button"
                className="btn-secondary"
                disabled={ignoreBusy}
                onClick={() => setIgnoreModalOpen(false)}
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
      {/* Notification Detail Modal */}
      {selectedNotif && (
        <div
          className="exec-modal-backdrop"
          role="dialog"
          aria-modal="true"
          onClick={() => setSelectedNotif(null)}
        >
          <div className="exec-modal-dialog notif-detail-dialog" onClick={(e) => e.stopPropagation()}>
            <div className="exec-modal-header">
              <div className="notif-detail-head-title">
                <span className={`notif-kind-pill ${selectedNotif.kind}`}>{selectedNotif.badge}</span>
                <strong>{selectedNotif.title}</strong>
              </div>
              <button
                type="button"
                className="btn-text-reset"
                onClick={() => setSelectedNotif(null)}
                aria-label="Close notification details"
              >
                ✕
              </button>
            </div>

            <div className="exec-modal-body notif-detail-body">
              {/* What happened */}
              <div className="notif-detail-meta">
                <span><strong>Action:</strong> {selectedNotif.detail}</span>
                <span><strong>Time:</strong> {fmt(selectedNotif.time)}</span>
                {selectedNotif.kind === 'data' && selectedNotif.dataRow?.HostName && (
                  <span><strong>Host:</strong> {selectedNotif.dataRow.HostName}</span>
                )}
                {selectedNotif.kind === 'data' && selectedNotif.dataRow?.AppName && (
                  <span><strong>App:</strong> {selectedNotif.dataRow.AppName}</span>
                )}
                {selectedNotif.kind === 'ddl' && selectedNotif.ddlRow?.HostName && (
                  <span><strong>Host:</strong> {selectedNotif.ddlRow.HostName}</span>
                )}
                {selectedNotif.kind === 'ddl' && selectedNotif.ddlRow?.AppName && (
                  <span><strong>App:</strong> {selectedNotif.ddlRow.AppName}</span>
                )}
              </div>

              {/* What Changed (DDL Diff) */}
              {selectedNotif.kind === 'ddl' && !notifEntryLoading && notifEntry && notifPrevEntry && (() => {
                const prevSql = notifPrevEntry.ObjectDefinition || notifPrevEntry.CommandText || '';
                const currSql = notifEntry.ObjectDefinition || notifEntry.CommandText || '';
                const diffRows = buildRows(prevSql, currSql, false);
                const diffStats = stats(diffRows);
                const items = collapse(diffRows, 2);
                const renderWords = (chunks: WordChunk[] | undefined, fallback: string, cls: string) =>
                  chunks
                    ? chunks.map((c, idx) =>
                        c.kind === 'same' ? (
                          <span key={idx}>{c.value}</span>
                        ) : (
                          <span key={idx} className={cls}>{c.value}</span>
                        )
                      )
                    : fallback;

                return (
                  <div className="notif-detail-section">
                    <div className="notif-detail-sec-header">
                      <span className="notif-detail-sec-title">What Changed</span>
                      <span className="notif-diff-stats">
                        {diffStats.added > 0 && <span className="notif-diff-stat add">+{diffStats.added}</span>}
                        {diffStats.removed > 0 && <span className="notif-diff-stat del">-{diffStats.removed}</span>}
                        {diffStats.added === 0 && diffStats.removed === 0 && (
                          <span className="notif-diff-stat">No SQL diff</span>
                        )}
                      </span>
                    </div>
                    {diffStats.added === 0 && diffStats.removed === 0 ? (
                      <div className="notif-detail-loading">No textual SQL changes (metadata or whitespace only).</div>
                    ) : (
                      <div className="notif-diff-box">
                        {items.map((it, idx) => {
                          if (it.type === 'gap') {
                            return (
                              <div key={`g-${idx}`} className="notif-diff-gap">
                                ⋯ {it.count} unchanged line{it.count === 1 ? '' : 's'}
                              </div>
                            );
                          }
                          const r = it.row;
                          if (r.lt === 'ctx' && r.rt === 'ctx') {
                            return (
                              <div key={`c-${idx}`} className="notif-diff-line ctx">
                                <span className="notif-diff-ln">{r.rn}</span>
                                <span className="notif-diff-sign"> </span>
                                <span className="notif-diff-code">{r.r || ' '}</span>
                              </div>
                            );
                          }
                          return (
                            <div key={`d-${idx}`}>
                              {r.lt === 'del' && (
                                <div className="notif-diff-line del">
                                  <span className="notif-diff-ln">{r.ln}</span>
                                  <span className="notif-diff-sign">-</span>
                                  <span className="notif-diff-code">
                                    {renderWords(r.lw, r.l ?? '', 'notif-w-del')}
                                  </span>
                                </div>
                              )}
                              {r.rt === 'add' && (
                                <div className="notif-diff-line add">
                                  <span className="notif-diff-ln">{r.rn}</span>
                                  <span className="notif-diff-sign">+</span>
                                  <span className="notif-diff-code">
                                    {renderWords(r.rw, r.r ?? '', 'notif-w-add')}
                                  </span>
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    )}
                  </div>
                );
              })()}

              {/* Query Executed */}
              <div className="notif-detail-section">
                <div className="notif-detail-sec-title">Query Executed</div>
                {selectedNotif.kind === 'ddl' ? (
                  notifEntryLoading ? (
                    <div className="notif-detail-loading">Loading executed SQL…</div>
                  ) : (
                    <pre className="notif-sql-pre">
                      {notifEntry?.CommandText || notifEntry?.ObjectDefinition || '-- SQL command not available'}
                    </pre>
                  )
                ) : selectedNotif.dataRow ? (
                  <pre className="notif-sql-pre">
                    {buildDataNotificationSql(selectedNotif.dataRow)}
                  </pre>
                ) : (
                  <div className="notif-detail-loading">No query details recorded.</div>
                )}
              </div>

              {/* Reflected Data */}
              {selectedNotif.kind === 'data' && selectedNotif.dataRow && (() => {
                const row = selectedNotif.dataRow;
                const pk = parseJsonObj(row.PrimaryKeyJson);
                const oldObj = parseJsonObj(row.OldRowJson);
                const newObj = parseJsonObj(row.NewRowJson);
                const cols = Array.from(new Set([...Object.keys(oldObj), ...Object.keys(newObj)]));
                const changedCount =
                  row.Operation === 'DELETE'
                    ? cols.length
                    : cols.filter((c) => formatCellVal(oldObj[c]) !== formatCellVal(newObj[c])).length;

                return (
                  <div className="notif-detail-section">
                    <div className="notif-detail-sec-title">
                      Reflected Data (
                      {row.Operation === 'DELETE'
                        ? `Row deleted · ${cols.length} column${cols.length === 1 ? '' : 's'}`
                        : `${changedCount} column${changedCount === 1 ? '' : 's'} changed`}
                      )
                    </div>
                    {cols.length === 0 ? (
                      <div className="notif-detail-loading">No row column data captured.</div>
                    ) : (
                      <div className="notif-data-table-wrap">
                        <table className="notif-data-table">
                          <thead>
                            <tr>
                              <th>Column</th>
                              <th>Before</th>
                              <th>{row.Operation === 'DELETE' ? 'State' : 'After'}</th>
                            </tr>
                          </thead>
                          <tbody>
                            {cols.map((col) => {
                              const oldStr = formatCellVal(oldObj[col]);
                              const newStr = row.Operation === 'DELETE' ? '— (deleted)' : formatCellVal(newObj[col]);
                              const isChanged = row.Operation === 'DELETE' || oldStr !== newStr;
                              const isPk = Object.prototype.hasOwnProperty.call(pk, col);
                              return (
                                <tr key={col} className={isChanged ? 'changed' : ''}>
                                  <td className="notif-col-name">
                                    {col}
                                    {isPk && <span className="notif-pk-tag">PK</span>}
                                  </td>
                                  <td className={isChanged ? 'notif-val-old' : ''}>{oldStr}</td>
                                  <td className={isChanged ? (row.Operation === 'DELETE' ? 'notif-val-old' : 'notif-val-new') : ''}>
                                    {newStr}
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                );
              })()}

              {selectedNotif.kind === 'ddl' && notifEntry && (
                <div className="notif-detail-section">
                  <div className="notif-detail-sec-title">Reflected Object</div>
                  <div className="notif-detail-meta">
                    <span><strong>Type:</strong> {notifEntry.ObjectType}</span>
                    <span><strong>Event:</strong> {notifEntry.EventType}</span>
                    <span><strong>Version:</strong> v{notifEntry.VersionNo}</span>
                  </div>
                </div>
              )}
            </div>

            <div className="exec-modal-footer">
              <button type="button" className="btn-secondary" onClick={() => setSelectedNotif(null)}>
                Close
              </button>
              {selectedNotif.kind === 'ddl' && selectedNotif.historyId && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setView({ kind: 'show', id: selectedNotif.historyId! });
                    setSelectedNotif(null);
                  }}
                >
                  Open in DDL Diff →
                </button>
              )}
              {selectedNotif.kind === 'data' && (
                <button
                  type="button"
                  className="btn-primary"
                  onClick={() => {
                    setView({ kind: 'query' });
                    setSelectedNotif(null);
                  }}
                >
                  Open SQL Query →
                </button>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
