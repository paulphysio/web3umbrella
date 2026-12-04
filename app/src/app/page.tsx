import { Suspense } from "react";
import Providers from "@/components/providers";
import App from "@/components/app";

export default function Page() {
  return (
    <Suspense fallback={<div className="min-h-dvh bg-sky-500" />}>
      <Providers>
        <App />
      </Providers>
    </Suspense>
  );
}
