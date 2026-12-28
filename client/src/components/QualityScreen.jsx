import React, { useState } from 'react';
import { CheckCircle2 } from 'lucide-react';
import {
  BarChart,
  Bar,
  XAxis,
  YAxis,
  Tooltip,
  ResponsiveContainer,
  Cell,
  LabelList,
} from 'recharts';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

const PLAIN_REASON = {
  exact_duplicate: 'Exact repeated row',
  date_after_deathdate: 'Date after death',
  start_after_deathdate: 'Started after death',
  stop_before_start: 'Ended before it started',
  unknown_patient: 'Unknown patient',
  blank_patient_id: 'Missing patient ID',
  blank_birthdate: 'Missing birth date',
  non_numeric_hba1c: 'Non-number test result',
};

export default function QualityScreen({ quality, error }) {
  const [showDetails, setShowDetails] = useState(false);

  const files = quality?.files || [];
  const reasons = quality?.reasons || [];
  const notes = quality?.notes || [];

  const totalLoaded = files.reduce((a, f) => a + f.loaded, 0);
  const totalKept = files.reduce((a, f) => a + f.kept, 0);
  const totalRemoved = files.reduce((a, f) => a + f.rejected, 0);
  const keptPct = totalLoaded > 0 ? ((totalKept / totalLoaded) * 100).toFixed(2) : '0.00';

  // Largest removal reason first, with file name beside it.
  const chartData = [...reasons]
    .sort((a, b) => b.count - a.count)
    .map((r) => ({
      label: `${PLAIN_REASON[r.reason] || r.reason.replaceAll('_', ' ')} (${r.file})`,
      count: r.count,
    }));

  const deathCertNote = notes.find((n) => n.rule.includes('death_certificate'));

  return (
    <div className="w-full max-w-[1080px] mx-auto px-6 py-10 space-y-6 text-left">
      <div className="space-y-1">
        <h1 className="text-3xl font-semibold text-[#F1F5F4]">Data quality</h1>
        <p className="text-base text-[#9DB0AD]">
          Totals from the cleaning step. No patient details are stored here.
        </p>
      </div>

      {error && (
        <Alert variant="destructive">
          <AlertTitle>Error</AlertTitle>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {!quality && !error && (
        <Card>
          <CardContent className="py-10 text-center text-[#9DB0AD]">Loading…</CardContent>
        </Card>
      )}

      {quality && (
        <>
          {/* Top row: 3 large numbers */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <Card>
              <CardContent className="pt-6 space-y-1">
                <div className="text-sm text-[#9DB0AD]">Rows loaded</div>
                <div className="font-mono-num text-4xl font-semibold text-[#F1F5F4]">
                  {totalLoaded.toLocaleString()}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6 space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-sm text-[#9DB0AD]">Rows kept</span>
                  <Badge>{keptPct}% kept</Badge>
                </div>
                <div className="font-mono-num text-4xl font-semibold text-[#3EE6B5]">
                  {totalKept.toLocaleString()}
                </div>
              </CardContent>
            </Card>
            <Card>
              <CardContent className="pt-6 space-y-1">
                <div className="text-sm text-[#9DB0AD]">Rows removed</div>
                <div className="font-mono-num text-4xl font-semibold text-[#F1F5F4]">
                  {totalRemoved.toLocaleString()}
                </div>
              </CardContent>
            </Card>
          </div>

          {/* One card per file with Balanced tick */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {files.map((f) => {
              const balanced = f.loaded === f.kept + f.rejected;
              return (
                <Card key={f.file}>
                  <CardHeader className="pb-2">
                    <div className="flex items-center justify-between gap-2">
                      <CardTitle className="font-mono text-sm">{f.file}</CardTitle>
                      {balanced && (
                        <span className="inline-flex items-center gap-1 text-xs font-medium text-[#3EE6B5]">
                          <CheckCircle2 className="w-4 h-4" />
                          Balanced
                        </span>
                      )}
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-1 text-sm text-[#9DB0AD]">
                    <div className="flex justify-between">
                      <span>Loaded</span>
                      <span className="font-mono-num text-[#F1F5F4]">{f.loaded.toLocaleString()}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Kept</span>
                      <span className="font-mono-num text-[#3EE6B5]">{f.kept.toLocaleString()}</span>
                    </div>
                    <div className="flex justify-between">
                      <span>Removed</span>
                      <span className="font-mono-num text-[#F1F5F4]">{f.rejected.toLocaleString()}</span>
                    </div>
                  </CardContent>
                </Card>
              );
            })}
          </div>

          {/* Removal reasons bar chart sorted largest first */}
          <Card>
            <CardHeader>
              <CardTitle className="text-xl">Why rows were removed</CardTitle>
            </CardHeader>
            <CardContent className="space-y-5">
              <div className="h-[240px] w-full">
                {chartData.length > 0 ? (
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart
                      data={chartData}
                      layout="vertical"
                      margin={{ top: 4, right: 56, left: 10, bottom: 4 }}
                    >
                      <XAxis
                        type="number"
                        tick={{ fill: '#9DB0AD', fontSize: 12, fontFamily: 'JetBrains Mono' }}
                        axisLine={{ stroke: 'rgba(157,176,173,0.2)' }}
                        tickLine={false}
                      />
                      <YAxis
                        type="category"
                        dataKey="label"
                        width={300}
                        tick={{ fill: '#F1F5F4', fontSize: 13, fontFamily: 'Space Grotesk' }}
                        axisLine={false}
                        tickLine={false}
                      />
                      <Tooltip
                        cursor={{ fill: 'rgba(62,230,181,0.08)' }}
                        contentStyle={{
                          background: '#0E1A19',
                          border: '1px solid rgba(157,176,173,0.3)',
                          borderRadius: '8px',
                          fontFamily: 'JetBrains Mono',
                          fontSize: '13px',
                          color: '#F1F5F4',
                        }}
                      />
                      <Bar dataKey="count" radius={[0, 6, 6, 0]} maxBarSize={28}>
                        {chartData.map((d) => (
                          <Cell key={d.label} fill="#3EE6B5" />
                        ))}
                        <LabelList
                          dataKey="count"
                          position="right"
                          formatter={(v) => Number(v).toLocaleString()}
                          style={{ fill: '#F1F5F4', fontSize: 13, fontFamily: 'JetBrains Mono' }}
                        />
                      </Bar>
                    </BarChart>
                  </ResponsiveContainer>
                ) : (
                  <div className="h-full flex items-center justify-center text-[#9DB0AD]">
                    No rows removed.
                  </div>
                )}
              </div>

              {deathCertNote && (
                <div className="rounded-lg border border-[#3EE6B5]/30 bg-[#3EE6B5]/8 px-4 py-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <div className="text-sm font-semibold text-[#F1F5F4]">Kept on purpose</div>
                    <p className="text-sm text-[#9DB0AD]">
                      Death certificate rows dated after the death date are valid records, so they are kept.
                    </p>
                  </div>
                  <span className="font-mono-num text-2xl font-semibold text-[#3EE6B5]">
                    {deathCertNote.count.toLocaleString()}
                  </span>
                </div>
              )}

              <div>
                <Button variant="outline" onClick={() => setShowDetails((v) => !v)}>
                  {showDetails ? 'Hide details' : 'Show details'}
                </Button>
              </div>
            </CardContent>
          </Card>

          {showDetails && (
            <div className="space-y-6">
              <Card>
                <CardHeader>
                  <CardTitle className="text-lg">Removal reasons</CardTitle>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>File</TableHead>
                        <TableHead>Reason</TableHead>
                        <TableHead className="text-right">Rows</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {reasons.map((r) => (
                        <TableRow key={`${r.file}-${r.reason}`}>
                          <TableCell className="font-mono">{r.file}</TableCell>
                          <TableCell>{PLAIN_REASON[r.reason] || r.reason}</TableCell>
                          <TableCell className="text-right font-mono-num">{r.count.toLocaleString()}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>

              <Card>
                <CardHeader>
                  <CardTitle className="text-lg">Warnings and notes</CardTitle>
                </CardHeader>
                <CardContent>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>Type</TableHead>
                        <TableHead>File</TableHead>
                        <TableHead>Rule</TableHead>
                        <TableHead className="text-right">Rows</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {notes.map((n) => (
                        <TableRow key={`${n.kind}-${n.file}-${n.rule}`}>
                          <TableCell>
                            <Badge variant={n.kind === 'assumption' ? 'outline' : 'secondary'}>
                              {n.kind}
                            </Badge>
                          </TableCell>
                          <TableCell className="font-mono">{n.file}</TableCell>
                          <TableCell className="font-mono text-xs">{n.rule}</TableCell>
                          <TableCell className="text-right font-mono-num">{n.count.toLocaleString()}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </CardContent>
              </Card>
            </div>
          )}
        </>
      )}
    </div>
  );
}
