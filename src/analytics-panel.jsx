import React, { useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import {
  Area,
  AreaChart,
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

function formatClock(ts) {
  try {
    return new Date(ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  } catch {
    return '';
  }
}

function formatMoney(v) {
  const n = Number(v) || 0;
  return '$' + n.toLocaleString(undefined, { minimumFractionDigits: n % 1 ? 2 : 0, maximumFractionDigits: 2 });
}

function readThemeColors() {
  const dark = document.documentElement.getAttribute('data-theme') !== 'light';
  const cs = getComputedStyle(document.documentElement);
  const accent = cs.getPropertyValue('--accent').trim() || (dark ? '#3b82f6' : '#2563eb');
  return {
    dark,
    accent,
    revenue: dark ? '#34d399' : '#16a34a',
    tipCount: dark ? '#f59e0b' : '#d97706',
    grid: dark ? 'rgba(255,255,255,0.08)' : 'rgba(15,23,42,0.08)',
    axis: dark ? '#8f96a6' : '#64748b',
    tooltipBg: dark ? 'rgba(13,15,20,0.94)' : 'rgba(255,255,255,0.96)',
    tooltipBorder: dark ? 'rgba(255,255,255,0.14)' : 'rgba(15,23,42,0.12)',
    ink: dark ? '#eef1f6' : '#0f172a',
    ink2: dark ? '#a1a8b8' : '#475569',
  };
}

function buildTimeBuckets(samples, supers, range) {
  const now = Date.now();
  const windowMs = range === '15m' ? 15 * 60_000 : range === '30m' ? 30 * 60_000 : 0;
  const minTs = windowMs ? now - windowMs : 0;

  const filteredSamples = (samples || []).filter((s) => s && s.ts >= minTs);
  const filteredSupers = (supers || []).filter((s) => s && (s.ts || 0) >= minTs && s.status !== 'dismissed');

  // Group into regular intervals (~2 min for 30m/session, ~1 min for 15m)
  const stepMs = range === '15m' ? 60_000 : 120_000;
  const earliestSample = filteredSamples.length ? filteredSamples[0].ts : now - 5 * stepMs;
  const earliestSuper = filteredSupers.length ? Math.min(...filteredSupers.map((s) => Number(s.ts) || now)) : now;
  const startRaw = windowMs ? now - windowMs : Math.min(earliestSample, earliestSuper, now - 4 * stepMs);
  const startBucket = Math.floor(startRaw / stepMs) * stepMs;
  const endBucket = Math.floor(now / stepMs) * stepMs;

  const map = new Map();
  for (let t = startBucket; t <= endBucket; t += stepMs) {
    map.set(t, {
      ts: t,
      label: formatClock(t),
      viewers: 0,
      sampleCount: 0,
      superAmount: 0,
      superCount: 0,
    });
  }
  if (!map.size) {
    map.set(endBucket, {
      ts: endBucket,
      label: formatClock(endBucket),
      viewers: 0,
      sampleCount: 0,
      superAmount: 0,
      superCount: 0,
    });
  }

  for (const s of filteredSamples) {
    const key = Math.floor(s.ts / stepMs) * stepMs;
    const row = map.get(key) || map.get(endBucket);
    if (!row) continue;
    row.viewers = Math.max(row.viewers, Number(s.viewers) || 0);
    row.sampleCount += 1;
  }

  // Carry forward last known viewer sample across empty gaps after the first recorded sample
  let lastViewers = 0;
  let seenSample = false;
  const ordered = [...map.values()].sort((a, b) => a.ts - b.ts);
  for (const row of ordered) {
    if (row.sampleCount > 0) {
      lastViewers = row.viewers;
      seenSample = true;
    } else if (seenSample) {
      row.viewers = lastViewers;
    }
  }

  for (const sc of filteredSupers) {
    const ts = Number(sc.ts) || now;
    const key = Math.floor(ts / stepMs) * stepMs;
    const row = map.get(key) || ordered[ordered.length - 1];
    if (!row) continue;
    row.superAmount = Number((row.superAmount + (Number(sc.amount) || 0)).toFixed(2));
    row.superCount += 1;
  }

  return ordered;
}

function ChartTooltip({ active, payload, label, colors, mode }) {
  if (!active || !payload?.length) return null;
  const point = payload[0]?.payload;
  return (
    <div
      className="an-tooltip"
      style={{
        background: colors.tooltipBg,
        borderColor: colors.tooltipBorder,
        color: colors.ink,
      }}
    >
      <div className="an-tt-time">{label}</div>
      {mode === 'viewers' ? (
        <div className="an-tt-row">
          <span>Viewers</span>
          <b className="num">{Number(point?.viewers || 0).toLocaleString()}</b>
        </div>
      ) : (
        <>
          <div className="an-tt-row">
            <span>Volume</span>
            <b className="num">{formatMoney(point?.superAmount || 0)}</b>
          </div>
          <div className="an-tt-row">
            <span>Super chats</span>
            <b className="num">{Number(point?.superCount || 0).toLocaleString()}</b>
          </div>
        </>
      )}
    </div>
  );
}

function AnalyticsApp({ getSnapshot, onOpenWatchCfg }) {
  const [range, setRange] = useState('all');
  const [snap, setSnap] = useState(() => getSnapshot());
  const [colors, setColors] = useState(() => readThemeColors());

  useEffect(() => {
    const refresh = () => setSnap(getSnapshot());
    refresh();
    const timer = setInterval(refresh, 4000);
    const onEvent = () => refresh();
    window.addEventListener('gather:analytics-update', onEvent);
    const mo = new MutationObserver(() => setColors(readThemeColors()));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
    return () => {
      clearInterval(timer);
      window.removeEventListener('gather:analytics-update', onEvent);
      mo.disconnect();
    };
  }, [getSnapshot]);

  const series = useMemo(
    () => buildTimeBuckets(snap.samples, snap.supers, range),
    [snap.samples, snap.supers, range],
  );

  const metrics = useMemo(() => {
    const validSupers = (snap.supers || []).filter((x) => x && x.status !== 'dismissed');
    const totalUsd = validSupers.reduce((sum, x) => sum + (Number(x.amount) || 0), 0);
    const count = validSupers.length;
    const avgUsd = count ? totalUsd / count : 0;
    const peakViewers = Math.max(
      snap.currentViewers || 0,
      ...series.map((d) => Number(d.viewers) || 0),
    );
    return {
      currentViewers: snap.currentViewers || 0,
      peakViewers,
      totalUsd,
      count,
      avgUsd,
      recentSupers: validSupers.slice().sort((a, b) => (b.ts || 0) - (a.ts || 0)).slice(0, 8),
    };
  }, [snap, series]);

  const handleExportCsv = () => {
    const header = 'timestamp,time,viewers,super_chat_usd,super_chat_count';
    const rows = series.map((r) => [
      new Date(r.ts).toISOString(),
      `"${r.label}"`,
      r.viewers,
      r.superAmount.toFixed(2),
      r.superCount,
    ].join(','));
    const csv = [header, ...rows].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gather-analytics-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}.csv`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };

  return (
    <div className="an-root">
      <div className="an-toolbar">
        <div className="seg sm an-range-seg" role="group" aria-label="Timeframe">
          <button type="button" className={range === 'all' ? 'on' : ''} onClick={() => setRange('all')}>Session</button>
          <button type="button" className={range === '30m' ? 'on' : ''} onClick={() => setRange('30m')}>30m</button>
          <button type="button" className={range === '15m' ? 'on' : ''} onClick={() => setRange('15m')}>15m</button>
        </div>
        <button type="button" className="btn sm ghost an-csv-btn" onClick={handleExportCsv}>
          Export CSV
        </button>
      </div>

      <div className="an-kpis">
        <div className="an-kpi">
          <span className="an-kpi-lbl">Live viewers</span>
          <b className="an-kpi-val num">{metrics.currentViewers.toLocaleString()}</b>
          <span className="an-kpi-sub num">Peak {metrics.peakViewers.toLocaleString()}</span>
        </div>
        <div className="an-kpi">
          <span className="an-kpi-lbl">Super chats</span>
          <b className="an-kpi-val num">{formatMoney(metrics.totalUsd)}</b>
          <span className="an-kpi-sub num">{metrics.count} {metrics.count === 1 ? 'tip' : 'tips'}</span>
        </div>
        <div className="an-kpi">
          <span className="an-kpi-lbl">Average tip</span>
          <b className="an-kpi-val num">{formatMoney(metrics.avgUsd)}</b>
          <span className="an-kpi-sub">{snap.liveOn ? 'On air' : 'Standby'}</span>
        </div>
      </div>

      <section className="an-sec" data-jump="Viewer growth">
        <div className="an-sec-head">
          <h3>Viewer growth</h3>
          <span className="an-sec-meta num">{series.length} intervals</span>
        </div>
        <div className="an-chart-box">
          <ResponsiveContainer width="100%" height={176}>
            <AreaChart data={series} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
              <defs>
                <linearGradient id="anViewerGrad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stopColor={colors.accent} stopOpacity={0.34} />
                  <stop offset="100%" stopColor={colors.accent} stopOpacity={0.02} />
                </linearGradient>
              </defs>
              <CartesianGrid stroke={colors.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: colors.axis, fontSize: 10 }}
                axisLine={false}
                tickLine={false}
                minTickGap={22}
              />
              <YAxis
                allowDecimals={false}
                tick={{ fill: colors.axis, fontSize: 10 }}
                axisLine={false}
                tickLine={false}
                width={34}
              />
              <Tooltip content={<ChartTooltip colors={colors} mode="viewers" />} />
              <Area
                type="monotone"
                dataKey="viewers"
                stroke={colors.accent}
                strokeWidth={2}
                fill="url(#anViewerGrad)"
                isAnimationActive={false}
                activeDot={{ r: 4, strokeWidth: 0, fill: colors.accent }}
              />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      </section>

      <section className="an-sec" data-jump="Super chats">
        <div className="an-sec-head">
          <h3>Super chat activity</h3>
          <span className="an-sec-meta">USD volume &amp; count</span>
        </div>
        <div className="an-chart-box">
          <ResponsiveContainer width="100%" height={176}>
            <ComposedChart data={series} margin={{ top: 8, right: 4, left: -8, bottom: 0 }}>
              <CartesianGrid stroke={colors.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis
                dataKey="label"
                tick={{ fill: colors.axis, fontSize: 10 }}
                axisLine={false}
                tickLine={false}
                minTickGap={22}
              />
              <YAxis
                yAxisId="usd"
                tickFormatter={(v) => `$${v}`}
                tick={{ fill: colors.axis, fontSize: 10 }}
                axisLine={false}
                tickLine={false}
                width={38}
              />
              <YAxis
                yAxisId="cnt"
                orientation="right"
                allowDecimals={false}
                tick={{ fill: colors.axis, fontSize: 10 }}
                axisLine={false}
                tickLine={false}
                width={22}
              />
              <Tooltip content={<ChartTooltip colors={colors} mode="supers" />} />
              <Bar
                yAxisId="usd"
                dataKey="superAmount"
                fill={colors.revenue}
                radius={[4, 4, 0, 0]}
                maxBarSize={24}
                isAnimationActive={false}
              />
              <Line
                yAxisId="cnt"
                type="monotone"
                dataKey="superCount"
                stroke={colors.tipCount}
                strokeWidth={2}
                dot={{ r: 2.5, fill: colors.tipCount, strokeWidth: 0 }}
                isAnimationActive={false}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </section>

      <section className="an-sec" data-jump="Recent super chats">
        <div className="an-sec-head">
          <h3>Recent super chats</h3>
          <span className="an-sec-meta num">{metrics.count}</span>
        </div>
        {metrics.recentSupers.length ? (
          <ul className="an-ledger">
            {metrics.recentSupers.map((item) => (
              <li key={item.id || `${item.name}-${item.ts}`} className="an-ledger-row">
                <div className="an-ledger-copy">
                  <div className="an-ledger-top">
                    <b>{item.name || 'Viewer'}</b>
                    <span className="an-ledger-meta">
                      {item.status === 'answered' ? 'Aired' : item.status === 'confirmed' ? 'Confirmed' : 'Pending'}
                      {' · '}
                      {formatClock(item.ts || Date.now())}
                    </span>
                  </div>
                  {item.text ? <p className="an-ledger-msg">{item.text}</p> : null}
                </div>
                <span className="an-ledger-amt num">{formatMoney(item.amount)}</span>
              </li>
            ))}
          </ul>
        ) : (
          <div className="an-empty">
            <p>Viewer growth and paid super chats appear here in real time during your show.</p>
            {typeof onOpenWatchCfg === 'function' ? (
              <button type="button" className="btn sm" onClick={onOpenWatchCfg}>
                Configure super chats
              </button>
            ) : null}
          </div>
        )}
      </section>
    </div>
  );
}

let mountedRoot = null;
let mountedEl = null;

export function mountAnalyticsPanel(container, opts = {}) {
  if (!container) return;
  if (mountedEl !== container) {
    mountedRoot?.unmount?.();
    mountedRoot = createRoot(container);
    mountedEl = container;
  }
  mountedRoot.render(
    <AnalyticsApp
      getSnapshot={opts.getSnapshot || (() => ({ samples: [], supers: [], currentViewers: 0, liveOn: false }))}
      onOpenWatchCfg={opts.onOpenWatchCfg}
    />,
  );
}
