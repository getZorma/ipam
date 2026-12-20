'use client';

import { Copy } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';

/**
 * Zeigt den Einladungslink einmalig an (nur ohne SMTP; sonst wurde die Einladung per Mail
 * versendet). Der Link ist ein Geheimnis: Er steht nur in diesem Dialog, nirgends im Audit.
 */
export function InviteLinkDialog({
  link,
  userName,
  onClose,
}: {
  /** `null` = Dialog geschlossen. */
  link: string | null;
  userName: string;
  onClose: () => void;
}) {
  const t = useTranslations('users.invite');
  return (
    <Dialog open={link !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('title')}</DialogTitle>
          <DialogDescription>{t('description', { name: userName })}</DialogDescription>
        </DialogHeader>
        <div className="flex items-center gap-2">
          <Input
            readOnly
            value={link ?? ''}
            aria-label={t('title')}
            className="ip-text text-xs"
            onFocus={(event) => event.currentTarget.select()}
          />
          <Button
            type="button"
            variant="outline"
            onClick={async () => {
              await navigator.clipboard?.writeText(link ?? '');
              toast.success(t('copied'));
            }}
          >
            <Copy aria-hidden />
            <span className="sr-only">{t('copied')}</span>
          </Button>
        </div>
        <DialogFooter>
          <Button type="button" onClick={onClose}>
            {t('close')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
