'use client';

import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState, useTransition } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import type { ProblemDetails } from '@/server/contracts/problem';
import { ProblemMessage } from './problem-message';
import type { VpnAction } from './types';

/** Pool anlegen: bestehender Container (Prefix-ID) oder neuer Container (CIDR). */
export function PoolForm({ createAction }: { createAction: VpnAction<{ id: number }> }) {
  const t = useTranslations('vpn.pool');
  const tc = useTranslations('common');
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [name, setName] = useState('');
  const [prefixId, setPrefixId] = useState('');
  const [cidr, setCidr] = useState('');
  const [allocPrefixLen, setAllocPrefixLen] = useState('31');
  const [isDefault, setIsDefault] = useState(false);
  const [description, setDescription] = useState('');
  const [problem, setProblem] = useState<ProblemDetails | null>(null);

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setProblem(null);
    startTransition(async () => {
      const result = await createAction({
        name: name.trim(),
        ...(prefixId.trim() ? { prefixId: Number(prefixId) } : {}),
        ...(cidr.trim() ? { cidr: cidr.trim() } : {}),
        allocPrefixLen: Number(allocPrefixLen),
        isDefault,
        description: description.trim() || null,
      });
      if (!result.ok) {
        setProblem(result.error);
        return;
      }
      toast.success(t('created'));
      setName('');
      setPrefixId('');
      setCidr('');
      setDescription('');
      router.refresh();
    });
  }

  return (
    <form className="grid gap-4 md:grid-cols-3" onSubmit={submit} data-testid="vpn-pool-form">
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="pool-name">{t('name')}</Label>
        <Input
          id="pool-name"
          required
          maxLength={100}
          value={name}
          onChange={(e) => setName(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="pool-prefix">{t('prefixId')}</Label>
        <Input
          id="pool-prefix"
          type="number"
          min={1}
          value={prefixId}
          onChange={(e) => setPrefixId(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="pool-cidr">{t('cidr')}</Label>
        <Input
          id="pool-cidr"
          className="font-mono"
          placeholder="10.255.0.0/24"
          value={cidr}
          onChange={(e) => setCidr(e.target.value)}
        />
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="pool-len">{t('allocPrefixLen')}</Label>
        <Input
          id="pool-len"
          type="number"
          min={1}
          max={127}
          required
          value={allocPrefixLen}
          onChange={(e) => setAllocPrefixLen(e.target.value)}
        />
        <p className="text-xs text-muted-foreground">{t('allocHint')}</p>
      </div>
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="pool-description">{t('description_')}</Label>
        <Input
          id="pool-description"
          maxLength={500}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
        />
      </div>
      <div className="flex items-center gap-3 pt-6">
        <Switch id="pool-default" checked={isDefault} onCheckedChange={setIsDefault} />
        <Label htmlFor="pool-default">{t('isDefault')}</Label>
      </div>
      {problem ? (
        <div className="md:col-span-3">
          <ProblemMessage problem={problem} />
        </div>
      ) : null}
      <div className="md:col-span-3">
        <Button type="submit" disabled={pending}>
          {tc('actions.create')}
        </Button>
      </div>
    </form>
  );
}
