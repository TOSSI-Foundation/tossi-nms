import type { Metadata } from "next";

export const metadata: Metadata = {
  title: "TOSSI NMS",
  description: "TOSSI NMS",
  icons: { icon: "/favicon.png" },
};

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body>{children}</body>
    </html>
  );
}
