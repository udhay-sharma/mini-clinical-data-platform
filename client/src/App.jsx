import React from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Badge } from '@/components/ui/badge';
import QueryTab from '@/components/QueryTab.jsx';
import QualityTab from '@/components/QualityTab.jsx';
import AttackTab from '@/components/AttackTab.jsx';

export default function App() {
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="bg-white border-b border-border">
        <div className="max-w-5xl mx-auto px-6 py-4 flex flex-wrap items-center justify-between gap-3 text-left">
          <div>
            <h1 className="text-lg font-semibold tracking-tight text-neutral-900">
              Clinical Data Platform
            </h1>
            <p className="text-xs text-neutral-500 mt-0.5">
              Aggregate cohort queries over pseudonymized, date-shifted clinical records.
            </p>
          </div>
          <Badge variant="outline" className="font-normal text-neutral-600 bg-neutral-50">
            Min cell size: 10 · Counts only
          </Badge>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6 py-6 text-left">
        <Tabs defaultValue="query">
          <TabsList>
            <TabsTrigger value="query">Query</TabsTrigger>
            <TabsTrigger value="quality">Data quality</TabsTrigger>
            <TabsTrigger value="attacks">Attack tests</TabsTrigger>
          </TabsList>

          <TabsContent value="query">
            <QueryTab />
          </TabsContent>

          <TabsContent value="quality">
            <QualityTab />
          </TabsContent>

          <TabsContent value="attacks">
            <AttackTab />
          </TabsContent>
        </Tabs>
      </main>
    </div>
  );
}
