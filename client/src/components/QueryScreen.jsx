import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useCountUp } from '@/hooks/useCountUp';

const PRESETS = [
  { label: 'Diabetes', diagnosisCode: '44054006', drugName: '', labCode: '', labOp: '>', labValue: '' },
  { label: 'Metformin', diagnosisCode: '', drugName: 'metformin', labCode: '', labOp: '>', labValue: '' },
  { label: 'Both', diagnosisCode: '44054006', drugName: 'metformin', labCode: '', labOp: '>', labValue: '' },
  { label: 'High result', diagnosisCode: '', drugName: '', labCode: '4548-4', labOp: '>', labValue: '5.7' },
];

function stepWords(prev, curr, idx) {
  if (idx === 0) return 'All cleaned records';
  if (curr.suppressed) return 'Hidden for privacy';
  if (!prev || prev.suppressed) return 'Matches this step';
  const left = prev.count - curr.count;
  if (left === 0) return curr.key === 'adult_at_first_metformin' ? 'All were adults' : 'None left';
  return `${left.toLocaleString()} left`;
}

export default function QueryScreen({ totalPatients }) {
  const [loadingStory, setLoadingStory] = useState(false);
  const [storyError, setStoryError] = useState(null);
  const [storySteps, setStorySteps] = useState([]);
  const [visibleCount, setVisibleCount] = useState(0);
  const [answer, setAnswer] = useState(null);

  const [diagnosisCode, setDiagnosisCode] = useState('');
  const [drugName, setDrugName] = useState('');
  const [labCode, setLabCode] = useState('');
  const [labOp, setLabOp] = useState('>');
  const [labValue, setLabValue] = useState('');
  const [loadingFilter, setLoadingFilter] = useState(false);
  const [filterResult, setFilterResult] = useState(null);

  const animatedAnswer = useCountUp(answer?.ok ? answer.count : 0, 650);
  const animatedCustom = useCountUp(filterResult?.ok ? filterResult.count : 0, 500);

  useEffect(() => {
    if (storySteps.length === 0) return;
    const reduced =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      setVisibleCount(storySteps.length);
      return;
    }
    let i = 1;
    setVisibleCount(1);
    const timer = setInterval(() => {
      i += 1;
      if (i > storySteps.length) {
        clearInterval(timer);
        return;
      }
      setVisibleCount(i);
    }, 450);
    return () => clearInterval(timer);
  }, [storySteps]);

  async function runStory() {
    setLoadingStory(true);
    setStoryError(null);
    setAnswer(null);
    setStorySteps([]);
    setVisibleCount(0);

    try {
      const [resRes, funRes] = await Promise.all([fetch('/api/research'), fetch('/api/funnel')]);
      const resData = await resRes.json();
      const funData = await funRes.json();

      if (!resRes.ok) {
        setAnswer({ ok: false, status: resRes.status, message: resData.error || 'Refused.' });
      } else {
        setAnswer({ ok: true, count: resData.count });
      }

      if (!funRes.ok) {
        setStoryError(funData.error || 'Could not load steps.');
        return;
      }

      const apiSteps = Array.isArray(funData.steps) ? funData.steps : [];
      const mapped = apiSteps.map((s) => {
        if (s.step === 'diabetes') return { key: s.step, label: 'Diabetes', code: '44054006', count: s.count, suppressed: s.suppressed };
        if (s.step === 'metformin') return { key: s.step, label: 'Took metformin', code: '', count: s.count, suppressed: s.suppressed };
        if (s.step === 'adult_at_first_metformin') return { key: s.step, label: 'Adult', code: '18+', count: s.count, suppressed: s.suppressed };
        return { key: s.step, label: 'High result later', code: '4548-4 > 5.7%', count: s.count, suppressed: s.suppressed };
      });

      setStorySteps([
        { key: 'all', label: 'All patients', code: '', count: totalPatients, suppressed: totalPatients <= 0 },
        ...mapped,
      ]);
    } catch {
      setStoryError('Could not reach the server.');
    } finally {
      setLoadingStory(false);
    }
  }

  async function runCustom(payload) {
    setLoadingFilter(true);
    setFilterResult(null);
    try {
      const res = await fetch('/api/count', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) {
        setFilterResult({ ok: false, status: res.status, message: data.error || 'Refused.' });
      } else {
        setFilterResult({ ok: true, count: data.count });
      }
    } catch {
      setFilterResult({ ok: false, status: 0, message: 'Could not reach the server.' });
    } finally {
      setLoadingFilter(false);
    }
  }

  function handleSubmit(e) {
    e.preventDefault();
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
    runCustom(payload);
  }

  function applyPreset(p) {
    setDiagnosisCode(p.diagnosisCode);
    setDrugName(p.drugName);
    setLabCode(p.labCode);
    setLabOp(p.labOp);
    setLabValue(p.labValue);
    const payload = {};
    if (p.diagnosisCode) payload.diagnosisCode = p.diagnosisCode;
    if (p.drugName) payload.drugName = p.drugName;
    if (p.labCode) payload.lab = { code: p.labCode, op: p.labOp, value: Number(p.labValue) };
    runCustom(payload);
  }

  const maxBar = Math.max(totalPatients, 1);

  return (
    <div className="w-full max-w-[920px] mx-auto px-6 py-10 space-y-8 text-left">
      <Card>
        <CardHeader className="space-y-4">
          <p className="text-2xl font-medium text-[#F1F5F4] leading-snug">
            How many adults with diabetes took metformin and later had a high blood sugar result?
          </p>
          <div>
            <Button size="lg" onClick={runStory} disabled={loadingStory}>
              {loadingStory ? 'Loading…' : 'Show answer'}
            </Button>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {storyError && (
            <Alert variant="destructive">
              <AlertTitle>Error</AlertTitle>
              <AlertDescription>{storyError}</AlertDescription>
            </Alert>
          )}

          {storySteps.length > 0 && (
            <div className="space-y-3 pt-2">
              {storySteps.slice(0, visibleCount).map((step, idx) => {
                const prev = idx > 0 ? storySteps[idx - 1] : null;
                const widthPct =
                  !step.suppressed && typeof step.count === 'number'
                    ? Math.max(2, (step.count / maxBar) * 100)
                    : 0;
                return (
                  <motion.div
                    key={step.key}
                    initial={{ opacity: 0, x: -10 }}
                    animate={{ opacity: 1, x: 0 }}
                    transition={{ duration: 0.3 }}
                    className={`rounded-lg border px-4 py-3.5 ${
                      step.suppressed
                        ? 'border-[#FF5C6C]/45 bg-[#FF5C6C]/10'
                        : 'border-[#9DB0AD]/16 bg-[#07100F]/65'
                    }`}
                  >
                    <div className="flex items-baseline justify-between gap-4">
                      <div className="flex items-baseline gap-2.5">
                        <span className="text-base font-medium text-[#F1F5F4]">{step.label}</span>
                        {step.code && (
                          <span className="font-mono text-xs text-[#9DB0AD]/75">{step.code}</span>
                        )}
                      </div>
                      <div className="flex items-baseline gap-3">
                        <span className="text-sm text-[#9DB0AD]">{stepWords(prev, step, idx)}</span>
                        {step.suppressed ? (
                          <Badge variant="destructive">Hidden</Badge>
                        ) : (
                          <span className="font-mono-num text-2xl font-semibold text-[#3EE6B5]">
                            {step.count.toLocaleString()}
                          </span>
                        )}
                      </div>
                    </div>
                    {!step.suppressed && (
                      <div className="h-2.5 w-full rounded-full bg-[#132422] overflow-hidden mt-2.5">
                        <motion.div
                          initial={{ width: 0 }}
                          animate={{ width: `${widthPct}%` }}
                          transition={{ duration: 0.45, ease: 'easeOut' }}
                          className="h-full rounded-full bg-[#3EE6B5]"
                        />
                      </div>
                    )}
                  </motion.div>
                );
              })}

              {visibleCount >= storySteps.length && answer && (
                <div className="pt-4">
                  {answer.ok ? (
                    <div className="rounded-xl border border-[#3EE6B5]/40 bg-[#3EE6B5]/10 px-6 py-5 flex flex-wrap items-baseline justify-between gap-4">
                      <span className="text-lg text-[#F1F5F4]">Answer</span>
                      <span className="font-mono-num text-6xl font-semibold text-[#3EE6B5]">
                        {animatedAnswer.toLocaleString()}
                      </span>
                    </div>
                  ) : (
                    <Alert variant="destructive">
                      <AlertTitle>Blocked</AlertTitle>
                      <AlertDescription>{answer.message}</AlertDescription>
                    </Alert>
                  )}
                </div>
              )}
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader className="space-y-3">
          <CardTitle className="text-xl">Ask your own</CardTitle>
          <div className="flex flex-wrap gap-2">
            {PRESETS.map((p) => (
              <Button
                key={p.label}
                type="button"
                variant="secondary"
                size="sm"
                disabled={loadingFilter}
                onClick={() => applyPreset(p)}
              >
                {p.label}
              </Button>
            ))}
          </div>
        </CardHeader>

        <CardContent className="space-y-5">
          <form onSubmit={handleSubmit} className="grid grid-cols-1 sm:grid-cols-12 gap-3.5 items-end">
            <label htmlFor="dx" className="sm:col-span-3 space-y-1.5">
              <span className="text-sm text-[#9DB0AD]">Condition code</span>
              <Input
                id="dx"
                name="diagnosisCode"
                value={diagnosisCode}
                onChange={(e) => setDiagnosisCode(e.target.value)}
                placeholder="44054006"
              />
            </label>
            <label htmlFor="drug" className="sm:col-span-3 space-y-1.5">
              <span className="text-sm text-[#9DB0AD]">Medicine</span>
              <Input
                id="drug"
                name="drugName"
                value={drugName}
                onChange={(e) => setDrugName(e.target.value)}
                placeholder="metformin"
              />
            </label>
            <label htmlFor="lab" className="sm:col-span-2 space-y-1.5">
              <span className="text-sm text-[#9DB0AD]">Test code</span>
              <Input
                id="lab"
                name="labCode"
                value={labCode}
                onChange={(e) => setLabCode(e.target.value)}
                placeholder="4548-4"
              />
            </label>
            <div className="sm:col-span-2 space-y-1.5">
              <span className="text-sm text-[#9DB0AD] block">Compare</span>
              <Select value={labOp} onValueChange={setLabOp} name="labOp">
                <SelectTrigger id="op">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value=">">&gt;</SelectItem>
                  <SelectItem value=">=">&gt;=</SelectItem>
                  <SelectItem value="<">&lt;</SelectItem>
                  <SelectItem value="<=">&lt;=</SelectItem>
                  <SelectItem value="=">=</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <label htmlFor="val" className="sm:col-span-2 space-y-1.5">
              <span className="text-sm text-[#9DB0AD]">Value</span>
              <Input
                id="val"
                name="labValue"
                type="number"
                step="any"
                value={labValue}
                onChange={(e) => setLabValue(e.target.value)}
                placeholder="5.7"
              />
            </label>
            <div className="sm:col-span-12 flex items-center gap-2 pt-1">
              <Button type="submit" disabled={loadingFilter}>
                {loadingFilter ? 'Counting…' : 'Count'}
              </Button>
              <Button
                type="button"
                variant="ghost"
                onClick={() => {
                  setDiagnosisCode('');
                  setDrugName('');
                  setLabCode('');
                  setLabOp('>');
                  setLabValue('');
                  setFilterResult(null);
                }}
              >
                Clear
              </Button>
            </div>
          </form>

          {filterResult && filterResult.ok && (
            <div className="rounded-xl border border-[#3EE6B5]/35 bg-[#07100F] px-5 py-4 flex items-baseline justify-between">
              <span className="text-base text-[#9DB0AD]">Matching patients</span>
              <span className="font-mono-num text-5xl font-semibold text-[#3EE6B5]">
                {animatedCustom.toLocaleString()}
              </span>
            </div>
          )}

          {filterResult && !filterResult.ok && (
            <Alert variant="destructive">
              <AlertTitle>Blocked</AlertTitle>
              <AlertDescription>{filterResult.message}</AlertDescription>
            </Alert>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
