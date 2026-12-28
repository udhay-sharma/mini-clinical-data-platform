import React, { useEffect, useState } from 'react';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';

export default function QualityTab() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(false);

  async function loadQuality() {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch('/api/quality');
      const body = await res.json();
      if (!res.ok) {
        setError(body.error || 'Failed to load quality summary.');
      } else {
        setData(body);
      }
    } catch {
      setError('Network error while loading /api/quality.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadQuality();
  }, []);

  return (
    <div className="space-y-5 text-left">
      <section className="rounded-lg border border-border bg-white p-6 space-y-5">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-border pb-3">
          <div>
            <h2 className="text-sm font-semibold text-neutral-900">Row balance per file</h2>
            <p className="text-xs text-neutral-500 mt-1">
              Aggregate loaded, kept, and rejected row counts. No patient details are included.
            </p>
          </div>
          <Button variant="outline" size="sm" onClick={loadQuality} disabled={loading}>
            Refresh
          </Button>
        </div>

        {error && (
          <Alert variant="destructive">
            <AlertTitle>Error</AlertTitle>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {data && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>File</TableHead>
                <TableHead className="text-right">Loaded</TableHead>
                <TableHead className="text-right">Kept</TableHead>
                <TableHead className="text-right">Rejected</TableHead>
                <TableHead className="w-28">Check</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.files.map((f) => {
                const balanced = f.loaded === f.kept + f.rejected;
                return (
                  <TableRow key={f.file}>
                    <TableCell className="font-mono text-xs font-medium text-neutral-900">{f.file}</TableCell>
                    <TableCell className="text-right tabular-nums">{f.loaded.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{f.kept.toLocaleString()}</TableCell>
                    <TableCell className="text-right tabular-nums">{f.rejected.toLocaleString()}</TableCell>
                    <TableCell>
                      <Badge variant={balanced ? 'secondary' : 'destructive'}>
                        {balanced ? 'Balanced' : 'Mismatch'}
                      </Badge>
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </section>

      {data && (
        <>
          <section className="rounded-lg border border-border bg-white p-6 space-y-4">
            <div className="border-b border-border pb-3">
              <h2 className="text-sm font-semibold text-neutral-900">Rejection reasons</h2>
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>File</TableHead>
                  <TableHead>Reason</TableHead>
                  <TableHead className="text-right w-28">Rows</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.reasons.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={3} className="text-neutral-500">
                      No rejected rows.
                    </TableCell>
                  </TableRow>
                ) : (
                  data.reasons.map((r) => (
                    <TableRow key={`${r.file}-${r.reason}`}>
                      <TableCell className="font-mono text-xs">{r.file}</TableCell>
                      <TableCell className="font-mono text-xs">{r.reason}</TableCell>
                      <TableCell className="text-right tabular-nums font-medium">{r.count.toLocaleString()}</TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </section>

          <section className="rounded-lg border border-border bg-white p-6 space-y-4">
            <div className="border-b border-border pb-3">
              <h2 className="text-sm font-semibold text-neutral-900">Warnings, normalizations, and assumptions</h2>
            </div>
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="w-28">Type</TableHead>
                  <TableHead>File</TableHead>
                  <TableHead>Rule</TableHead>
                  <TableHead className="text-right w-28">Rows</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.notes.map((n) => (
                  <TableRow key={`${n.kind}-${n.file}-${n.rule}`}>
                    <TableCell>
                      <Badge variant={n.kind === 'assumption' ? 'outline' : 'secondary'}>{n.kind}</Badge>
                    </TableCell>
                    <TableCell className="font-mono text-xs">{n.file}</TableCell>
                    <TableCell className="font-mono text-xs">{n.rule}</TableCell>
                    <TableCell className="text-right tabular-nums font-medium">{n.count.toLocaleString()}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </section>
        </>
      )}
    </div>
  );
}
