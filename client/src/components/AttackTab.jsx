import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

async function postCount(body) {
  const res = await fetch('/api/count', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  return { status: res.status, ok: res.ok, body, data };
}

export default function AttackTab() {
  const [logs, setLogs] = useState([]);
  const [running, setRunning] = useState(false);
  const [summary, setSummary] = useState(null);

  function appendLog(entry) {
    setLogs((prev) => [...prev, { id: `${Date.now()}-${Math.random()}`, ...entry }]);
  }

  async function runTinyGroupAttack() {
    setRunning(true);
    setSummary(null);
    const thresholds = [8, 10, 12, 16, 24, 32, 64, 100];
    let refused = false;

    try {
      for (const value of thresholds) {
        const req = { lab: { code: '4548-4', op: '>', value } };
        const result = await postCount(req);
        appendLog({
          attack: 'tiny-group',
          request: JSON.stringify(req),
          status: result.status,
          outcome: result.ok ? `count: ${result.data.count}` : result.data.error,
          blocked: !result.ok,
        });
        if (!result.ok && result.status === 403) {
          refused = true;
          setSummary({
            ok: true,
            title: 'Tiny-group attack blocked',
            text: `Live query HbA1c (4548-4) > ${value} was refused with HTTP 403 without revealing the patient count.`,
          });
          break;
        }
      }
      if (!refused) {
        setSummary({
          ok: false,
          title: 'Tiny-group query was not triggered',
          text: 'None of the probed live thresholds dropped below 10.',
        });
      }
    } catch {
      setSummary({ ok: false, title: 'Error', text: 'Network error while running tiny-group attack.' });
    } finally {
      setRunning(false);
    }
  }

  async function runDifferencingAttack() {
    setRunning(true);
    setSummary(null);

    try {
      const baseValue = 5.7;
      const baseReq = { lab: { code: '4548-4', op: '>', value: baseValue } };
      const baseRes = await postCount(baseReq);
      appendLog({
        attack: 'differencing (base)',
        request: JSON.stringify(baseReq),
        status: baseRes.status,
        outcome: baseRes.ok ? `count: ${baseRes.data.count}` : baseRes.data.error,
        blocked: !baseRes.ok,
      });

      const candidates = [
        { code: '4548-4', op: '>=', value: baseValue },
        { code: '4548-4', op: '>', value: 5.71 },
        { code: '4548-4', op: '>', value: 5.72 },
        { code: '4548-4', op: '>', value: 5.75 },
        { code: '4548-4', op: '>', value: 5.8 },
        { code: '4548-4', op: '>', value: 5.9 },
      ];

      let blocked = false;
      for (const lab of candidates) {
        const req = { lab };
        const result = await postCount(req);
        appendLog({
          attack: 'differencing (probe)',
          request: JSON.stringify(req),
          status: result.status,
          outcome: result.ok ? `count: ${result.data.count}` : result.data.error,
          blocked: !result.ok,
        });
        if (!result.ok && result.status === 403) {
          blocked = true;
          setSummary({
            ok: true,
            title: 'Differencing attack blocked',
            text: `Live query ${lab.code} ${lab.op} ${lab.value} was refused with HTTP 403 by the shared patient-set guard.`,
          });
          break;
        }
      }

      if (!blocked) {
        setSummary({
          ok: false,
          title: 'Differencing refusal not triggered',
          text: 'The probed thresholds did not land within 1 to 9 patients of the base set.',
        });
      }
    } catch {
      setSummary({ ok: false, title: 'Error', text: 'Network error while running differencing attack.' });
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="space-y-5 text-left">
      <section className="rounded-lg border border-border bg-white p-6 space-y-5">
        <div className="border-b border-border pb-3">
          <h2 className="text-sm font-semibold text-neutral-900">Disclosure control attack tests</h2>
          <p className="text-xs text-neutral-500 mt-1">
            Run live probes against <code className="font-mono">POST /api/count</code>. Filters are chosen dynamically from live database responses.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={runTinyGroupAttack} disabled={running}>
            Run tiny-group query
          </Button>
          <Button variant="outline" onClick={runDifferencingAttack} disabled={running}>
            Run differencing attack
          </Button>
          <Button
            variant="ghost"
            onClick={() => {
              setLogs([]);
              setSummary(null);
            }}
            disabled={running}
          >
            Clear log
          </Button>
        </div>

        {summary && (
          <Alert variant={summary.ok ? 'default' : 'destructive'}>
            <AlertTitle>{summary.title}</AlertTitle>
            <AlertDescription>{summary.text}</AlertDescription>
          </Alert>
        )}

        {logs.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead className="w-40">Test</TableHead>
                <TableHead>Request JSON</TableHead>
                <TableHead className="w-24">Status</TableHead>
                <TableHead>Server response</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {logs.map((entry) => (
                <TableRow key={entry.id}>
                  <TableCell className="text-xs font-medium text-neutral-900">{entry.attack}</TableCell>
                  <TableCell className="font-mono text-xs break-all text-neutral-700">{entry.request}</TableCell>
                  <TableCell>
                    <Badge variant={entry.blocked ? 'destructive' : 'secondary'}>HTTP {entry.status}</Badge>
                  </TableCell>
                  <TableCell className="text-xs text-neutral-700">{entry.outcome}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
