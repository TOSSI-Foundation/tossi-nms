'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';

// "/" is the Overview. Replace, so Back does not land here and bounce forward again.
export default function Home() {
  const router = useRouter();
  useEffect(() => {
    router.replace('/overview');
  }, [router]);

  return null;
}
