import { Toaster } from "@/components/ui/sonner";

// Rendered as a sibling of the route tree so loading it never remounts pages.
// HeroUI date inputs provide their own HeroUIProvider locally.
export default function AppProviders() {
  return (
    <>
      <Toaster position="top-center" richColors />
    </>
  );
}
