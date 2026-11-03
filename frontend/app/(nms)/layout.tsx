"use client";

import "../globals.scss";
import { AuthProvider } from "@/utils/auth";
import { CookiesProvider } from "react-cookie";
import { is401UnauthorizedError, is403ForbiddenError } from "@/utils/errors";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

import AppShell from "@/components/tossi/AppShell";
import React from "react";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: (failureCount, error) => {
        if (is401UnauthorizedError(error) || is403ForbiddenError(error)) {
          return false;
        }
        return failureCount < 3;
      }
    }
  }
});

export default function NmsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <CookiesProvider>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>
          <AppShell>{children}</AppShell>
        </AuthProvider>
      </QueryClientProvider>
    </CookiesProvider>
  );
}
