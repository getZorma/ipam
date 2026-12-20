'use client';

import ReactMarkdown from 'react-markdown';
import rehypeSanitize from 'rehype-sanitize';

/**
 * Changelog aus dem Manifest (Markdown, unsanitisiert – Plan B §3.7). Roh-HTML wird nicht
 * interpretiert (react-markdown ohne `rehype-raw`), zusätzlich filtert `rehype-sanitize` das
 * erzeugte HTML nach dem Standardschema (keine Skripte, Event-Handler oder `javascript:`-Links).
 * Links öffnen ohne Referrer in einem neuen Tab.
 */
export function Changelog({ markdown }: { markdown: string }) {
  return (
    <div className="prose-sm flex max-w-prose flex-col gap-2 text-sm [&_a]:text-primary [&_a]:underline [&_h1]:text-base [&_h1]:font-semibold [&_h2]:font-semibold [&_li]:ml-4 [&_ul]:list-disc">
      <ReactMarkdown
        rehypePlugins={[rehypeSanitize]}
        components={{
          a: ({ href, children }) => (
            <a href={href} target="_blank" rel="noopener noreferrer nofollow">
              {children}
            </a>
          ),
        }}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  );
}
