/**
 * RSC-environment version of client exports
 *
 * This file is used when importing "@rangojs/router/client" from RSC (server components).
 * It re-exports the server's createLoader so that loader definitions work in both
 * environments with the same import.
 *
 * The bundler uses the "react-server" export condition to select this file
 * in RSC context, while the regular client.tsx is used in client components.
 */

// From html.ts directly, never via ./client.js: every export of that
// "use client" module is an opaque client reference here.
import * as Html from "./html.js";

// Re-export everything from client.tsx (Outlet, useLoader, etc.)
// These are safe to use in RSC context
export {
  Outlet,
  ParallelOutlet,
  useOutlet,
  type OutletState,
  useLoader,
  ErrorBoundary,
  type ErrorBoundaryProps,
} from "./client.js";

export {
  useFetchLoader,
  useRefreshLoaders,
  type LoadFunction,
  type UseLoaderResult,
  type UseFetchLoaderResult,
  type UseLoaderOptions,
} from "./use-loader.js";

export { createLoader } from "./route-definition.js";

// A module that is not "use client" and declares a component's `.use` can
// evaluate in the RSC realm too.
export {
  clientUrls,
  loader,
  loading,
  revalidate,
  transition,
} from "./client-urls/client-urls.js";
export type {
  ClientUrlComponent,
  ClientUrlPatterns,
  ClientUrlRouteRecord,
  ClientUrlUse,
} from "./client-urls/client-urls.js";

// "use client" hooks the default ./client entry exports. They are client
// references in the RSC graph, identical in kind to useHref/useReverse/
// useHandle already forwarded below; forward them so the RSC client entry's
// hook surface matches the default entry. useNavigation/useAction stay omitted
// (they drive client-only navigation/action state — see note below).
export { useRouter } from "./browser/react/use-router.js";
export { usePathname } from "./browser/react/use-pathname.js";
export { useInterceptSource } from "./browser/react/use-intercept-source.js";
export { useBeforeReload } from "./browser/react/use-before-reload.js";
export type { BeforeReloadEvent } from "./browser/types.js";
export { useSearchParams } from "./browser/react/use-search-params.js";
export type {
  SearchParamsInit,
  SetSearchParams,
  SetSearchParamsOptions,
} from "./browser/react/use-search-params.js";
export { useParams } from "./browser/react/use-params.js";
// CSP nonce for userland head-script components (analytics/GTM/inline init);
// forwarded so the RSC client entry's hook surface matches the default entry.
export { useNonce } from "./browser/react/nonce-context.js";
export { useMount } from "./browser/react/use-mount.js";
export {
  useSegments,
  type SegmentsState,
} from "./browser/react/use-segments.js";
export {
  useLinkStatus,
  type LinkStatus,
} from "./browser/react/use-link-status.js";
export {
  useScrollRestoration,
  type ScrollRestorationProps,
} from "./browser/react/ScrollRestoration.js";

export {
  Link,
  type LinkProps,
  type PrefetchStrategy,
} from "./browser/react/Link.js";

export {
  NavigationProvider,
  type NavigationProviderProps,
} from "./browser/react/NavigationProvider.js";

export { href } from "./href-client.js";

export { MountContext } from "./browser/react/mount-context.js";

// useNavigation and useAction are NOT re-exported here because they use client-side state

export { createHandle, isHandle, type Handle } from "./handle.js";

export { Meta } from "./handles/meta.js";
export type { MetaDescriptor, MetaDescriptorBase } from "./router/types.js";
export {
  Script,
  type ScriptConfig,
  type ScriptAttributes,
} from "./handles/script.js";
export { Html };
export { Breadcrumbs, type BreadcrumbItem } from "./handles/breadcrumbs.js";

export {
  createLocationState,
  type LocationStateDefinition,
  type LocationStateEntry,
  type LocationStateOptions,
} from "./browser/react/location-state-shared.js";

export { useHref } from "./browser/react/use-href.js";

export { useReverse } from "./browser/react/use-reverse.js";

export { useHandle } from "./browser/react/use-handle.js";
export { usePushHandle } from "./browser/react/use-push-handle.js";

export { useLocationState } from "./browser/react/location-state.js";
