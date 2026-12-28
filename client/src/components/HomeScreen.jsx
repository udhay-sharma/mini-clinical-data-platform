import React from 'react';
import { motion } from 'motion/react';
import { SlidersHorizontal, EyeOff, Hash, ShieldCheck, ArrowRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import DnaHelix from '@/components/DnaHelix.jsx';
import { useCountUp } from '@/hooks/useCountUp';

const HOW_IT_WORKS = [
  { key: 'clean', title: 'Clean', icon: SlidersHorizontal, text: 'Fix formats and drop broken or repeated rows.' },
  { key: 'hide', title: 'Hide', icon: EyeOff, text: 'Remove names and shift every patient’s dates.' },
  { key: 'count', title: 'Count', icon: Hash, text: 'Return patient totals only, never individual rows.' },
  { key: 'protect', title: 'Protect', icon: ShieldCheck, text: 'Block tiny groups and subtraction tricks automatically.' },
];

const ACTION_CARDS = [
  {
    tab: 'query',
    title: 'Query',
    text: 'Follow the step-by-step count or ask your own.',
  },
  {
    tab: 'quality',
    title: 'Data quality',
    text: 'Check loaded, kept, and removed rows per file.',
  },
  {
    tab: 'attacks',
    title: 'Attack lab',
    text: 'Watch the guard block two common privacy tricks.',
  },
];

export default function HomeScreen({ onNavigate, totalPatients = 0, totalRecords = 0 }) {
  const animPatients = useCountUp(totalPatients, 800);
  const animRecords = useCountUp(totalRecords, 950);
  const animMinGroup = useCountUp(10, 550);

  return (
    <div className="w-full max-w-[1280px] mx-auto px-6 pb-16 space-y-20">
      {/* Hero */}
      <section className="min-h-[calc(100vh-72px)] py-4 flex items-center">
        <div className="w-full grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          <motion.div
            initial={{ opacity: 0, y: 18 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.5, ease: 'easeOut' }}
            className="lg:col-span-5 space-y-6 text-left"
          >
            <div className="space-y-3">
              <p className="font-mono text-xs uppercase tracking-[0.18em] text-[#3EE6B5]">
                Private clinical data platform
              </p>
              <h1 className="text-5xl sm:text-6xl font-semibold tracking-tight text-[#F1F5F4] leading-[1.05]">
                Count patients.
                <br />
                <span className="text-[#3EE6B5]">See no one.</span>
              </h1>
            </div>
            <p className="text-xl text-[#9DB0AD] max-w-md leading-relaxed">
              Researchers get totals, never records.
            </p>
            <div className="flex flex-wrap items-center gap-3 pt-1">
              <Button size="lg" onClick={() => onNavigate('query')}>
                Try a query
              </Button>
              <Button size="lg" variant="outline" onClick={() => onNavigate('attacks')}>
                Try to break it
              </Button>
            </div>
          </motion.div>

          <motion.div
            initial={{ opacity: 0, y: 14, scale: 0.97 }}
            animate={{ opacity: 1, y: 0, scale: 1 }}
            transition={{ duration: 0.6, delay: 0.08, ease: 'easeOut' }}
            className="lg:col-span-7 flex items-center justify-center"
          >
            <DnaHelix />
          </motion.div>
        </div>
      </section>

      {/* Three large live API stats with count-up */}
      <section className="grid grid-cols-1 md:grid-cols-3 gap-5 text-left">
        <Card>
          <CardContent className="pt-6 space-y-1">
            <div className="text-sm text-[#9DB0AD]">Patients</div>
            <div className="font-mono-num text-5xl font-semibold text-[#3EE6B5]">
              {totalPatients > 0 ? animPatients.toLocaleString() : '—'}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6 space-y-1">
            <div className="text-sm text-[#9DB0AD]">Records processed</div>
            <div className="font-mono-num text-5xl font-semibold text-[#F1F5F4]">
              {totalRecords > 0 ? animRecords.toLocaleString() : '—'}
            </div>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="pt-6 space-y-1">
            <div className="text-sm text-[#9DB0AD]">Minimum group size</div>
            <div className="font-mono-num text-5xl font-semibold text-[#F1F5F4]">
              {animMinGroup}
            </div>
          </CardContent>
        </Card>
      </section>

      {/* How it works — 4 steps joined by a line that draws on scroll */}
      <section className="space-y-8 text-left">
        <h2 className="text-3xl font-semibold tracking-tight text-[#F1F5F4]">How it works</h2>

        <div className="relative">
          <div
            aria-hidden="true"
            className="hidden lg:block absolute top-11 left-[12.5%] right-[12.5%] h-[2px] bg-[#9DB0AD]/15"
          >
            <motion.div
              initial={{ scaleX: 0 }}
              whileInView={{ scaleX: 1 }}
              viewport={{ once: true, amount: 0.5 }}
              transition={{ duration: 0.85, ease: 'easeOut' }}
              style={{ transformOrigin: 'left center' }}
              className="h-full w-full bg-[#3EE6B5]"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-5 relative">
            {HOW_IT_WORKS.map((step, idx) => {
              const Icon = step.icon;
              return (
                <motion.div
                  key={step.key}
                  initial={{ opacity: 0, y: 14 }}
                  whileInView={{ opacity: 1, y: 0 }}
                  viewport={{ once: true, amount: 0.35 }}
                  transition={{ duration: 0.35, delay: idx * 0.08 }}
                >
                  <Card className="h-full">
                    <CardHeader className="pb-2 space-y-3">
                      <div className="flex items-center justify-between">
                        <div className="w-10 h-10 rounded-lg border border-[#3EE6B5]/35 bg-[#3EE6B5]/10 flex items-center justify-center">
                          <Icon className="w-5 h-5 text-[#3EE6B5]" />
                        </div>
                        <span className="font-mono text-xs text-[#9DB0AD]">0{idx + 1}</span>
                      </div>
                      <CardTitle className="text-xl">{step.title}</CardTitle>
                    </CardHeader>
                    <CardContent>
                      <p className="text-base text-[#9DB0AD] leading-relaxed">{step.text}</p>
                    </CardContent>
                  </Card>
                </motion.div>
              );
            })}
          </div>
        </div>
      </section>

      {/* See it in action — 3 clickable cards */}
      <section className="space-y-6 text-left">
        <h2 className="text-3xl font-semibold tracking-tight text-[#F1F5F4]">See it in action</h2>
        <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
          {ACTION_CARDS.map((card) => (
            <button
              key={card.tab}
              type="button"
              onClick={() => {
                onNavigate(card.tab);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              className="group text-left rounded-xl border border-[#9DB0AD]/18 bg-[#0E1A19] p-6 transition-all cursor-pointer hover:border-[#3EE6B5]/60 hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3EE6B5]"
            >
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-xl font-semibold text-[#F1F5F4] group-hover:text-[#3EE6B5] transition-colors">
                  {card.title}
                </h3>
                <ArrowRight className="w-5 h-5 text-[#9DB0AD] group-hover:text-[#3EE6B5] group-hover:translate-x-0.5 transition-all" />
              </div>
              <p className="text-base text-[#9DB0AD] mt-2 leading-relaxed">{card.text}</p>
            </button>
          ))}
        </div>
      </section>
    </div>
  );
}
