import { QueryClient } from "@tanstack/react-query";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (count, err) => {
        // Auth and git errors won't fix themselves on retry.
        const kind = (err as { kind?: string }).kind;
        if (kind === "auth" || kind === "git") return false;
        return count < 2;
      },
      refetchOnWindowFocus: true,
      staleTime: 2000,
    },
  },
});
