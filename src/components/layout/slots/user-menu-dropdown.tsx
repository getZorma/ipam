'use client';

import { LogOut, ShieldCheck, UserRound } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import { useRef } from 'react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { LOCALE_COOKIE } from '@/i18n/config';

export interface UserMenuLabels {
  open: string;
  signedInAs: string;
  account: string;
  language: string;
  german: string;
  english: string;
  logout: string;
  devActor: string;
}

/** Client-Teil des Benutzermenüs (Slot `user-menu.tsx`, Besitzer AP-B1). */
export function UserMenuDropdown({
  displayName,
  devActor,
  labels,
}: {
  displayName: string;
  devActor: boolean;
  labels: UserMenuLabels;
}) {
  const router = useRouter();
  const locale = useLocale();
  const logoutForm = useRef<HTMLFormElement>(null);

  function switchLocale(next: string) {
    if (next !== 'de' && next !== 'en') return;
    // Die Sprache steht nur im Cookie (keine Präfixe in der URL); der Server rendert neu.
    document.cookie = `${LOCALE_COOKIE}=${next}; Path=/; Max-Age=31536000; SameSite=Lax`;
    router.refresh();
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" aria-label={labels.open} data-testid="user-menu">
            <UserRound aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="min-w-56">
          <DropdownMenuLabel className="flex flex-col gap-0.5">
            <span className="text-xs font-normal text-muted-foreground">{labels.signedInAs}</span>
            <span className="truncate">{displayName}</span>
            {devActor ? (
              <span className="text-xs font-normal text-muted-foreground">{labels.devActor}</span>
            ) : null}
          </DropdownMenuLabel>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem asChild>
              <Link href="/account/security">
                <ShieldCheck aria-hidden />
                {labels.account}
              </Link>
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
            {labels.language}
          </DropdownMenuLabel>
          <DropdownMenuRadioGroup value={locale} onValueChange={switchLocale}>
            <DropdownMenuRadioItem value="de">{labels.german}</DropdownMenuRadioItem>
            <DropdownMenuRadioItem value="en">{labels.english}</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            data-testid="logout"
            onSelect={() => logoutForm.current?.requestSubmit()}
          >
            <LogOut aria-hidden />
            {labels.logout}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {/* Normales Formular statt fetch: Der Browser folgt der Weiterleitung zum Login. */}
      <form ref={logoutForm} method="post" action="/api/auth/logout" hidden />
    </>
  );
}
