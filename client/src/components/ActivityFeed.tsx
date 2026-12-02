import { useEffect, useState } from 'react';
import { api } from '../api';
import type { HistoryRow } from '../types';
import EntryList from './EntryList';
import SlidingNumber from './ui/SlidingNumber';
import SmoothScroll from './ui/SmoothScroll';

interface Props {
  activeId?: number;
  basket: number[];
  onOpen: (id: number, fullScreen?: boolean) => void;
  onToggle: (id: number) => void;
  refreshTick?: number;
}

export default function ActivityFeed(p: Props) {
  const [rows, setRows] = useState<HistoryRow[]>([]);
  const [logins, setLogins] = useState<string[]>([]);
  const [login, setLogin] = useState('');
  const [type, setType] = useState('');
  const [search, setSearch] = useState('');
  const [searchContent, setSearchContent] = useState(false);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    let cancelled = false;
    api.logins().then((l) => { if (!cancelled) setLogins(l); }).catch(() => undefined);
    return () => { cancelled = true; };
  }, [p.refreshTick]);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(() => {
      // Parse YYYY-MM-DD as local wall-clock midnight (matching SQL Server SYSDATETIME)
      const fromParam = from ? `${from}T00:00:00` : '';
      let toEx = '';
      if (to) {
        const [y, m, d] = to.split('-').map(Number);
        const nextDay = new Date(y, m - 1, d + 1);
        const pad = (n: number) => String(n).padStart(2, '0');
        toEx = `${nextDay.getFullYear()}-${pad(nextDay.getMonth() + 1)}-${pad(nextDay.getDate())}T00:00:00`;
      }
      api
        .activity({
          login,
          type,
          search,
          searchContent,
          from: fromParam,
          to: toEx,
        })
        .then((r) => {
          if (cancelled) return;
          setRows(r);
          setErr('');
        })
        .catch((e) => {
          if (!cancelled) setErr(e.message);
        })
        .finally(() => {
          if (!cancelled) setLoading(false);
        });
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [login, type, search, searchContent, from, to, p.refreshTick]);

  const hasFilters = Boolean(login || type || search || from || to);
  const resetFilters = () => {
    setLogin('');
    setType('');
    setSearch('');
    setFrom('');
    setTo('');
  };

  return (
    <div className="activity-pane">
      <div className="filters-container col">
        <div className="search-row">
          <div className="search-box">
            <input
              placeholder={searchContent ? 'Filter by SQL code or object…' : 'Filter by object name…'}
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="input-search"
            />
            {search && (
              <button className="btn-clear-search" onClick={() => setSearch('')} title="Clear search">
                ✕
              </button>
            )}
          </div>
          <button
            type="button"
            className={`btn-sql-toggle ${searchContent ? 'active' : ''}`}
            onClick={() => setSearchContent((v) => !v)}
            title="Toggle searching inside SQL definitions & commands"
            aria-pressed={searchContent}
          >
            &lt;/&gt; SQL
          </button>
        </div>
        <div className="filter-row">
          <select value={login} onChange={(e) => setLogin(e.target.value)} className="select-author">
            <option value="">All authors</option>
            {logins.map((l) => (
              <option key={l} value={l}>
                {l}
              </option>
            ))}
          </select>
          <select value={type} onChange={(e) => setType(e.target.value)} className="select-type">
            {['', 'PROCEDURE', 'TABLE', 'VIEW', 'FUNCTION', 'TRIGGER'].map((t) => (
              <option key={t} value={t}>
                {t ? `${t}s` : 'All types'}
              </option>
            ))}
          </select>
        </div>
        <div className="filter-row dates">
          <div className="date-field">
            <label>From</label>
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} />
          </div>
          <div className="date-field">
            <label>To</label>
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} />
          </div>
        </div>
      </div>

      <div className="list-status-bar">
        <span>
          {loading ? (
            'Loading log…'
          ) : (
            <>
              <SlidingNumber value={rows.length} /> event{rows.length === 1 ? '' : 's'}
            </>
          )}
        </span>
        {hasFilters && (
          <button className="btn-text-reset" onClick={resetFilters}>
            Reset filters
          </button>
        )}
      </div>

      {err && <div className="error-box pad">{err}</div>}

      <SmoothScroll className="activity-scroll" lerp={0.15}>
        <EntryList
          rows={rows}
          showObject
          activeId={p.activeId}
          basket={p.basket}
          onOpen={p.onOpen}
          onToggle={p.onToggle}
        />
      </SmoothScroll>
    </div>
  );
}
