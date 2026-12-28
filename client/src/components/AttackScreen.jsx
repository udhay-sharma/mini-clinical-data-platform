import React, { useEffect, useState } from 'react';
import { motion } from 'motion/react';
import { RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';

async function postCount(body) {
  const res = await fetch('/api/count', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  return { status: res.status, ok: res.ok, body, data };
}

function ShieldStamp() {
  return (
    <motion.div
      initial={{ scale: 0.75, opacity: 0 }}
      animate={{ scale: 1, opacity: 1 }}
      transition={{ type: 'spring', stiffness: 280, damping: 18 }}
      className="inline-flex items-center gap-2 rounded-lg border border-[#FF5C6C]/50 bg-[#FF5C6C]/15 px-3 py-1.5 text-[#FF5C6C] font-semibold text-sm"
    >
      <svg viewBox="0 0 24 24" className="w-4 h-4" fill="none" stroke="currentColor" strokeWidth="2.2" aria-hidden="true">
        <path d="M12 2L4 5.5v6c0 5.5 3.6 9.6 8 11 4.4-1.4 8-5.5 8-11v-6L12 2z" />
        <line x1="9" y1="9" x2="15" y2="15" />
        <line x1="15" y1="9" x2="9" y2="15" />
      </svg>
      Blocked
    </motion.div>
  );
}

export default function AttackScreen() {
  const [running, setRunning] = useState(false);
  const [storyCards, setStoryCards] = useState([]);
  const [visibleCount, setVisibleCount] = useState(0);
  const [lastMode, setLastMode] = useState(null);
  const [showRequest, setShowRequest] = useState(false);
  const [error, setError] = useState(null);

  // Reveal story cards one at a time.
  useEffect(() => {
    if (storyCards.length === 0) return;
    const reduced =
      window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      setVisibleCount(storyCards.length);
      return;
    }
    setVisibleCount(1);
    let i = 1;
    const timer = setInterval(() => {
      i += 1;
      if (i > storyCards.length) {
        clearInterval(timer);
        return;
      }
      setVisibleCount(i);
    }, 650);
    return () => clearInterval(timer);
  }, [storyCards]);

  async function runSingleOut() {
    setRunning(true);
    setLastMode('single');
    setStoryCards([]);
    setVisibleCount(0);
    setShowRequest(false);
    setError(null);

    const thresholds = [8, 10, 12, 16, 24, 32, 64, 100];
    try {
      for (const value of thresholds) {
        const req = { lab: { code: '4548-4', op: '>', value } };
        const res = await postCount(req);
        if (!res.ok && res.status === 403) {
          setStoryCards([
            {
              step: 1,
              title: `How many people have a blood sugar result above ${value}?`,
              blocked: true,
              request: JSON.stringify(req),
            },
            {
              step: 2,
              title: 'Why: fewer than 10 people matched, so showing the count could identify someone.',
              why: true,
            },
          ]);
          break;
        }
      }
    } catch {
      setError('Could not reach the server.');
    } finally {
      setRunning(false);
    }
  }

  async function runSubtract() {
    setRunning(true);
    setLastMode('subtract');
    setStoryCards([]);
    setVisibleCount(0);
    setShowRequest(false);
    setError(null);

    try {
      const baseReq = { lab: { code: '4548-4', op: '>', value: 5.7 } };
      const baseRes = await postCount(baseReq);
      const baseAnswer = baseRes.ok ? baseRes.data.count : null;

      const targetReq = { lab: { code: '4548-4', op: '>', value: 5.8 } };
      const targetRes = await postCount(targetReq);

      setStoryCards([
        {
          step: 1,
          title: 'How many are above 5.7?',
          count: baseAnswer,
          blocked: !baseRes.ok,
          request: JSON.stringify(baseReq),
        },
        {
          step: 2,
          title: 'How many are above 5.8?',
          blocked: !targetRes.ok && targetRes.status === 403,
          count: targetRes.ok ? targetRes.data.count : null,
          request: JSON.stringify(targetReq),
        },
        {
          step: 3,
          title: 'Why: subtracting the answers would reveal a group under 10.',
          why: true,
        },
      ]);
    } catch {
      setError('Could not reach the server.');
    } finally {
      setRunning(false);
    }
  }

  function handleReplay() {
    if (lastMode === 'subtract') runSubtract();
    else if (lastMode === 'single') runSingleOut();
  }

  return (
    <div className="w-full max-w-[900px] mx-auto px-6 py-10 space-y-6 text-left">
      <div className="space-y-2">
        <h1 className="text-3xl font-semibold text-[#F1F5F4]">Attack lab</h1>
        <p className="text-base text-[#9DB0AD]">
          Pick an attack to watch the privacy guard stop it step by step.
        </p>
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button size="lg" variant="destructive" onClick={runSingleOut} disabled={running}>
          Single out a few people
        </Button>
        <Button size="lg" variant="outline" onClick={runSubtract} disabled={running}>
          Subtract two queries
        </Button>
        {storyCards.length > 0 && (
          <Button variant="ghost" onClick={handleReplay} disabled={running}>
            <RotateCcw className="w-4 h-4" />
            Replay
          </Button>
        )}
      </div>

      {error && (
        <Card className="border-[#FF5C6C]/45 bg-[#FF5C6C]/10">
          <CardContent className="pt-6 text-[#FFF1F3]">{error}</CardContent>
        </Card>
      )}

      {storyCards.length > 0 && (
        <div className="space-y-4">
          {storyCards.slice(0, visibleCount).map((card) => (
            <motion.div
              key={card.step}
              initial={{ opacity: 0, y: 12 }}
              animate={{ opacity: 1, y: 0 }}
              transition={{ duration: 0.3 }}
            >
              <Card
                className={
                  card.blocked
                    ? 'border-[#FF5C6C]/50 bg-[#FF5C6C]/8'
                    : card.why
                      ? 'border-[#9DB0AD]/25 bg-[#0E1A19]'
                      : 'border-[#3EE6B5]/35 bg-[#0E1A19]'
                }
              >
                <CardHeader className="pb-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-3">
                      <Badge variant={card.blocked ? 'destructive' : 'outline'}>
                        Step {card.step}
                      </Badge>
                      <CardTitle className="text-lg">{card.title}</CardTitle>
                    </div>
                    {card.blocked && <ShieldStamp />}
                    {!card.blocked && typeof card.count === 'number' && (
                      <span className="font-mono-num text-4xl font-semibold text-[#3EE6B5]">
                        {card.count.toLocaleString()}
                      </span>
                    )}
                  </div>
                </CardHeader>
                {showRequest && card.request && (
                  <CardContent className="pt-0">
                    <div className="rounded-lg border border-[#9DB0AD]/20 bg-[#07100F] px-4 py-2.5 font-mono text-xs text-[#9DB0AD] break-all">
                      POST /api/count {card.request}
                    </div>
                  </CardContent>
                )}
              </Card>
            </motion.div>
          ))}

          <div>
            <Button variant="outline" size="sm" onClick={() => setShowRequest((v) => !v)}>
              {showRequest ? 'Hide request' : 'Show request'}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
}
