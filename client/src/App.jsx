import React, { useEffect, useState } from 'react';
import { MotionConfig } from 'motion/react';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import HomeScreen from '@/components/HomeScreen.jsx';
import QueryScreen from '@/components/QueryScreen.jsx';
import QualityScreen from '@/components/QualityScreen.jsx';
import AttackScreen from '@/components/AttackScreen.jsx';

export default function App() {
  const [tab, setTab] = useState('home');
  const [quality, setQuality] = useState(null);
  const [qualityError, setQualityError] = useState(null);

  useEffect(() => {
    let active = true;
    fetch('/api/quality')
      .then(async (res) => {
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || 'Could not load data summary.');
        if (active) setQuality(body);
      })
      .catch((err) => {
        if (active) setQualityError(err.message || 'Could not reach the server.');
      });
    return () => {
      active = false;
    };
  }, []);

  const patientsFile = quality?.files?.find((f) => f.file === 'patients.csv');
  const totalPatients = patientsFile ? patientsFile.kept : 0;
  const totalRecords = quality?.files ? quality.files.reduce((sum, f) => sum + f.loaded, 0) : 0;

  function goTo(nextTab) {
    setTab(nextTab);
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  return (
    <MotionConfig reducedMotion="user">
      <div className="min-h-screen flex flex-col bg-[#07100F] text-[#F1F5F4]">
        <Tabs value={tab} onValueChange={goTo} className="flex-1 flex flex-col">
          <header className="sticky top-0 z-30 border-b border-[#9DB0AD]/14 bg-[#07100F]/90 backdrop-blur-md">
            <div className="max-w-[1220px] mx-auto px-6 h-16 flex items-center justify-between gap-4">
              <button
                type="button"
                onClick={() => goTo('home')}
                className="text-base font-semibold tracking-tight text-[#F1F5F4] cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3EE6B5] rounded"
              >
                Clinical Counts
              </button>

              <TabsList>
                <TabsTrigger value="home">Home</TabsTrigger>
                <TabsTrigger value="query">Query</TabsTrigger>
                <TabsTrigger value="quality">Data quality</TabsTrigger>
                <TabsTrigger value="attacks">Attack lab</TabsTrigger>
              </TabsList>
            </div>
          </header>

          <main className="flex-1">
            <TabsContent value="home">
              <HomeScreen
                onNavigate={goTo}
                totalPatients={totalPatients}
                totalRecords={totalRecords}
              />
            </TabsContent>
            <TabsContent value="query">
              <QueryScreen totalPatients={totalPatients} />
            </TabsContent>
            <TabsContent value="quality">
              <QualityScreen quality={quality} error={qualityError} />
            </TabsContent>
            <TabsContent value="attacks">
              <AttackScreen />
            </TabsContent>
          </main>
        </Tabs>

        <footer className="border-t border-[#3EE6B5]/45 bg-[#07100F]">
          <div className="max-w-[1220px] mx-auto px-6 py-8 grid grid-cols-1 md:grid-cols-3 gap-6 text-left">
            <div className="space-y-1.5">
              <div className="text-base font-semibold text-[#F1F5F4]">Clinical Counts</div>
              <p className="text-sm text-[#9DB0AD]">Totals from medical records, never patient rows.</p>
            </div>

            <nav aria-label="Footer navigation" className="flex flex-col gap-1.5 text-sm">
              <button
                type="button"
                onClick={() => goTo('home')}
                className="text-left text-[#9DB0AD] hover:text-[#3EE6B5] cursor-pointer w-fit"
              >
                Home
              </button>
              <button
                type="button"
                onClick={() => goTo('query')}
                className="text-left text-[#9DB0AD] hover:text-[#3EE6B5] cursor-pointer w-fit"
              >
                Query
              </button>
              <button
                type="button"
                onClick={() => goTo('quality')}
                className="text-left text-[#9DB0AD] hover:text-[#3EE6B5] cursor-pointer w-fit"
              >
                Data quality
              </button>
              <button
                type="button"
                onClick={() => goTo('attacks')}
                className="text-left text-[#9DB0AD] hover:text-[#3EE6B5] cursor-pointer w-fit"
              >
                Attack lab
              </button>
            </nav>

            <div className="space-y-1.5 text-sm text-[#9DB0AD]">
              <p>Coherent Data Set, MITRE, CC BY 4.0. Synthetic patients only. Prototype.</p>
              <a
                href="https://github.com/udhay-sharma/mini-clinical-data-platform"
                target="_blank"
                rel="noreferrer"
                className="inline-block text-[#3EE6B5] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3EE6B5] rounded"
              >
                GitHub repository
              </a>
            </div>
          </div>
        </footer>
      </div>
    </MotionConfig>
  );
}
