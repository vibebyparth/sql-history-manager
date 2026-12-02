import { useEffect, useMemo, useState } from 'react';
import { motion } from 'motion/react';
import { api } from '../api';
import type { ObjectRow } from '../types';
import { fmtRelative, fmt, fmtDateGroup, localDateKey, typeIcon } from '../util';
import SlidingNumber from './ui/SlidingNumber';
import SmoothScroll from './ui/SmoothScroll';

const TYPES = ['', 'PROCEDURE', 'TABLE', 'VIEW', 'FUNCTION', 'TRIGGER'];

interface Props {
  selected?: { schema: string; name: string };
  onSelect: (o: ObjectRow) => void;
  refreshTick?: number;
}

export default function ObjectList({ selected, onSelect, refreshTick = 0 }: Props) {
  const [search, setSearch] = useState('');
  const [type, setType] = useState('');
  const [searchContent, setSearchContent] = useState(false);
  const [rows, setRows] = useState<ObjectRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [err, setErr] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});

  const groups = useMemo(() => {
    const map = new Map<string, ObjectRow[]>();
    for (const row of rows) {
      const key = localDateKey(row.LastChanged);
      const list = map.get(key);
      if (list) list.push(row);
      else map.set(key, [row]);
    }
    return Array.from(map.entries()).map(([key, items]) => ({
      key,
      label: fmtDateGroup(key),
      items,
    }));
  }, [rows]);

  const allCollapsed = groups.length > 0 && groups.every((g) => collapsed[g.key]);
  const toggleGroup = (key: string) =>
    setCollapsed((prev) => ({ ...prev, [key]: !prev[key] }));
  const toggleAll = () =>
    setCollapsed(
      allCollapsed ? {} : Object.fromEntries(groups.map((g) => [g.key, true]))
    );

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    const t = setTimeout(() => {
      api
        .objects(search, type, searchContent)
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
  }, [search, type, searchContent, refreshTick]);

  return (
    <div className="objects-pane">
      <div className="filters-container">
        <div className="search-row">
          <div className="search-box">
            <input
              placeholder={searchContent ? 'Search SQL code… (Ctrl+K)' : 'Search objects… (Ctrl+K)'}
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
        <select value={type} onChange={(e) => setType(e.target.value)} className="select-type">
          {TYPES.map((t) => (
            <option key={t} value={t}>
              {t ? `${t}s` : 'All types'}
            </option>
          ))}
        </select>
      </div>

      <div className="list-status-bar">
        <span>
          {loading ? (
            'Searching…'
          ) : (
            <>
              <SlidingNumber value={rows.length} /> object{rows.length === 1 ? '' : 's'}
            </>
          )}
        </span>
        <div className="list-status-actions">
          {groups.length > 1 && (
            <button type="button" className="btn-text-reset" onClick={toggleAll}>
              {allCollapsed ? 'Expand all' : 'Collapse all'}
            </button>
          )}
          {(search || type) && (
            <button
              className="btn-text-reset"
              onClick={() => {
                setSearch('');
                setType('');
              }}
            >
              Reset
            </button>
          )}
        </div>
      </div>

      {err && <div className="error-box pad">{err}</div>}

      <SmoothScroll className="olist-scroll" lerp={0.15}>
        <ul className="olist">
          {loading && !rows.length && (
            <li className="skeleton-wrap">
              <div className="skeleton-row" />
              <div className="skeleton-row" />
              <div className="skeleton-row" />
            </li>
          )}
          {groups.map((group) => {
            const isCollapsed = Boolean(collapsed[group.key]);
            return (
              <li key={group.key} className="olist-group">
                <button
                  type="button"
                  className={`olist-date-header ${isCollapsed ? 'collapsed' : ''}`}
                  onClick={() => toggleGroup(group.key)}
                  aria-expanded={!isCollapsed}
                >
                  <span className="olist-chevron" aria-hidden="true">▾</span>
                  <span className="olist-date-label">{group.label}</span>
                  <span className="olist-date-count">{group.items.length}</span>
                </button>
                {!isCollapsed && (
                  <ul className="olist-group-items">
                    {group.items.map((o) => {
                      const active = selected?.schema === o.SchemaName && selected?.name === o.ObjectName;
                      return (
                        <motion.li
                          key={`${o.SchemaName}.${o.ObjectName}`}
                          className={`olist-item ${active ? 'active' : ''}`}
                          onClick={() => onSelect(o)}
                          initial={false}
                        >
                          <div className="entry-top">
                            <span className={`ti t-${o.ObjectType}`}>{typeIcon(o.ObjectType)}</span>
                            <span
                              className={`entry-name ${o.IsDropped ? 'dropped' : ''}`}
                              title={`${o.SchemaName ? `${o.SchemaName}.` : ''}${o.ObjectName}`}
                            >
                              {o.SchemaName && <span className="schema-prefix">{o.SchemaName}.</span>}
                              <b>{o.ObjectName}</b>
                            </span>
                            {o.IsDropped && <span className="badge-dropped">DROPPED</span>}
                            <span className="ver-badge">{o.ChangeCount} rev</span>
                          </div>
                          <div className="entry-meta">
                            <span className="meta-login">{o.LastLogin}</span>
                            <span className="meta-divider">•</span>
                            <span className="meta-time" title={fmt(o.LastChanged)}>
                              {fmtRelative(o.LastChanged)}
                            </span>
                          </div>
                        </motion.li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
          {!rows.length && !loading && !err && (
            <li className="list-empty-state">
              <span className="empty-icon">🔍</span>
              <span>No matching objects found.</span>
            </li>
          )}
        </ul>
      </SmoothScroll>
    </div>
  );
}
