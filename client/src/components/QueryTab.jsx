import React, { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

export default function QueryTab() {
  const [diagnosisCode, setDiagnosisCode] = useState('');
  const [drugName, setDrugName] = useState('');
  const [labCode, setLabCode] = useState('');
  const [labOp, setLabOp] = useState('>');
  const [labValue, setLabValue] = useState('');

  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState(null);
  const [researchResult, setResearchResult] = useState(null);
  const [funnel, setFunnel] = useState([]);
  const [funnelError, setFunnelError] = useState(null);

  async function handleCountSubmit(e) {
    e.preventDefault();
    setLoading(true);
    setResult(null);

    const payload = {};
    if (diagnosisCode.trim()) payload.diagnosisCode = diagnosisCode.trim();
    if (drugName.trim()) payload.drugName = drugName.trim();
    if (labCode.trim() || labValue.trim()) {
      payload.lab = {
        code: labCode.trim(),
        op: labOp,
        value: labValue.trim() === '' ? NaN : Number(labValue),
      };
    }

    try {
      const res = await fetch('/api/count', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setResult({ ok: false, status: res.status, message: data.error || 'Request refused.' });
      } else {
        setResult({ ok: true, status: res.status, count: data.count });
      }
    } catch {
      setResult({ ok: false, status: 0, message: 'Network error while querying /api/count.' });
    } finally {
      setLoading(false);
    }
  }

  async function handleRunResearch() {
    setLoading(true);
    setResearchResult(null);
    setFunnelError(null);
    try {
      const [resRes, funRes] = await Promise.all([fetch('/api/research'), fetch('/api/funnel')]);
      const resData = await resRes.json();
      if (!resRes.ok) {
        setResearchResult({ ok: false, status: resRes.status, message: resData.error || 'Refused.' });
      } else {
        setResearchResult({ ok: true, count: resData.count, description: resData.description });
      }

      const funData = await funRes.json();
      if (!funRes.ok) {
        setFunnelError(funData.error || 'Failed to load funnel.');
      } else {
        setFunnel(Array.isArray(funData.steps) ? funData.steps : []);
      }
    } catch {
      setResearchResult({ ok: false, status: 0, message: 'Network error while querying research endpoints.' });
    } finally {
      setLoading(false);
    }
  }

  function handleReset() {
    setDiagnosisCode('');
    setDrugName('');
    setLabCode('');
    setLabOp('>');
    setLabValue('');
    setResult(null);
  }

  const maxFunnel = funnel.reduce((m, s) => (!s.suppressed && s.count > m ? s.count : m), 0);

  return (
    <div className="space-y-5 text-left">
      <section className="rounded-lg border border-border bg-white p-6 space-y-5">
        <div className="border-b border-border pb-3">
          <h2 className="text-sm font-semibold text-neutral-900">Cohort count</h2>
          <p className="text-xs text-neutral-500 mt-1">
            Count distinct patients matching all supplied filters. Counts under 10 and differencing queries are refused.
          </p>
        </div>

        <form onSubmit={handleCountSubmit} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <label htmlFor="diagnosis-code" className="space-y-1.5 block">
              <span className="text-xs font-medium text-neutral-700">Diagnosis code (SNOMED)</span>
              <Input
                id="diagnosis-code"
                name="diagnosisCode"
                value={diagnosisCode}
                onChange={(e) => setDiagnosisCode(e.target.value)}
                placeholder="e.g. 44054006"
              />
            </label>

            <label htmlFor="drug-name" className="space-y-1.5 block">
              <span className="text-xs font-medium text-neutral-700">Generic drug name</span>
              <Input
                id="drug-name"
                name="drugName"
                value={drugName}
                onChange={(e) => setDrugName(e.target.value)}
                placeholder="e.g. metformin"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <label htmlFor="lab-code" className="space-y-1.5 block">
              <span className="text-xs font-medium text-neutral-700">Lab code (LOINC)</span>
              <Input
                id="lab-code"
                name="labCode"
                value={labCode}
                onChange={(e) => setLabCode(e.target.value)}
                placeholder="e.g. 4548-4"
              />
            </label>

            <div className="space-y-1.5 block">
              <span className="text-xs font-medium text-neutral-700 block">Operator</span>
              <Select value={labOp} onValueChange={setLabOp} name="labOp">
                <SelectTrigger id="lab-op">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value=">">&gt; (greater than)</SelectItem>
                  <SelectItem value=">=">&gt;= (at least)</SelectItem>
                  <SelectItem value="<">&lt; (less than)</SelectItem>
                  <SelectItem value="<=">&lt;= (at most)</SelectItem>
                  <SelectItem value="=">= (equal to)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <label htmlFor="lab-value" className="space-y-1.5 block">
              <span className="text-xs font-medium text-neutral-700">Lab value</span>
              <Input
                id="lab-value"
                name="labValue"
                type="number"
                step="any"
                value={labValue}
                onChange={(e) => setLabValue(e.target.value)}
                placeholder="e.g. 5.7"
              />
            </label>
          </div>

          <div className="flex items-center gap-2 pt-1">
            <Button type="submit" disabled={loading}>
              Run count
            </Button>
            <Button type="button" variant="outline" onClick={handleReset} disabled={loading}>
              Clear
            </Button>
          </div>
        </form>

        {result && (
          <div>
            {result.ok ? (
              <Alert>
                <AlertTitle>Matching patients</AlertTitle>
                <AlertDescription className="text-3xl font-semibold tabular-nums text-neutral-900 mt-1">
                  {result.count.toLocaleString()}
                </AlertDescription>
              </Alert>
            ) : (
              <Alert variant="destructive">
                <AlertTitle>Query refused (HTTP {result.status})</AlertTitle>
                <AlertDescription>{result.message}</AlertDescription>
              </Alert>
            )}
          </div>
        )}
      </section>

      <section className="rounded-lg border border-border bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-border pb-3">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">Research question</h2>
            <p className="text-xs text-neutral-500 mt-1">
              Diabetes (44054006), age 18+ at first metformin START date, HbA1c (4548-4, %) above 5.7 on a later calendar day.
            </p>
          </div>
          <Button type="button" variant="outline" onClick={handleRunResearch} disabled={loading}>
            Load research answer &amp; funnel
          </Button>
        </div>

        {researchResult && (
          <div>
            {researchResult.ok ? (
              <Alert>
                <AlertTitle>Research cohort count</AlertTitle>
                <AlertDescription className="space-y-1">
                  <div className="text-3xl font-semibold tabular-nums text-neutral-900">
                    {researchResult.count.toLocaleString()}
                  </div>
                  <div className="text-xs text-neutral-500">{researchResult.description}</div>
                </AlertDescription>
              </Alert>
            ) : (
              <Alert variant="destructive">
                <AlertTitle>Refused (HTTP {researchResult.status})</AlertTitle>
                <AlertDescription>{researchResult.message}</AlertDescription>
              </Alert>
            )}
          </div>
        )}

        {funnelError && (
          <Alert variant="destructive">
            <AlertTitle>Funnel error</AlertTitle>
            <AlertDescription>{funnelError}</AlertDescription>
          </Alert>
        )}

        {funnel.length > 0 && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Step</TableHead>
                <TableHead className="w-56">Proportion</TableHead>
                <TableHead className="w-28 text-right">Patients</TableHead>
                <TableHead className="w-36">Status</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {funnel.map((s) => {
                const pct = !s.suppressed && maxFunnel > 0 ? Math.round((s.count / maxFunnel) * 100) : 0;
                return (
                  <TableRow key={s.step}>
                    <TableCell className="font-medium text-neutral-900">{s.label}</TableCell>
                    <TableCell>
                      {s.suppressed ? (
                        <span className="text-xs text-neutral-400">—</span>
                      ) : (
                        <div className="h-2 w-full rounded-sm bg-neutral-100 overflow-hidden">
                          <div className="h-full bg-primary rounded-sm" style={{ width: `${pct}%` }} />
                        </div>
                      )}
                    </TableCell>
                    <TableCell className="text-right tabular-nums font-medium">
                      {s.suppressed ? 'Suppressed' : s.count.toLocaleString()}
                    </TableCell>
                    <TableCell>
                      {s.suppressed ? (
                        <Badge variant="destructive">{s.reason || 'suppressed'}</Badge>
                      ) : (
                        <Badge variant="secondary">Visible</Badge>
                      )}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>
    </div>
  );
}
