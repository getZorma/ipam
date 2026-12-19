import { LoadingState } from '@/components/common/states';

/** Ladezustand der obersten Ebene; Fachseiten bringen bei Bedarf ein eigenes `loading.tsx` mit. */
export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-5xl p-6">
      <LoadingState rows={6} />
    </div>
  );
}
