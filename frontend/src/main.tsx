import { StrictMode, lazy, Suspense } from "react";
import { createRoot } from "react-dom/client";
import "./styles.css";

// "/" is the public submit form; "/admin" is the management app. Each is its own chunk, so a
// visitor submitting a GIF never downloads the admin code.
const isAdminPath = location.pathname === "/admin" || location.pathname.startsWith("/admin/");
const Page = lazy(() => (isAdminPath ? import("./admin/entry") : import("./public/SubmitPage")));

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Suspense fallback={null}>
      <Page />
    </Suspense>
  </StrictMode>,
);
