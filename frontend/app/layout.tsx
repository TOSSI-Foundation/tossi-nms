import type { Metadata } from "next";
import "@fontsource/roboto-mono/400.css";
import "@fontsource/roboto-mono/500.css";

export const metadata: Metadata = {
  title: "TOSSI NMS",
  description: "TOSSI NMS",
  icons: { icon: "/favicon.png" },
};

// Applies the saved theme before first paint so the page never flashes.
const themeInit = `try{var t=localStorage.getItem("tossi-theme");if(t==="light"||t==="dark")document.documentElement.setAttribute("data-theme",t)}catch(e){}`;

export default function RootLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInit }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
