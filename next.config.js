/** @type {import('next').NextConfig} */
const nextConfig = {
  // The till's service worker must always be re-checked, or an old copy could
  // stick around on a device after an update.
  async headers() {
    return [
      {
        source: "/pos-sw.js",
        headers: [
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "Service-Worker-Allowed", value: "/admin/" },
        ],
      },
    ];
  },
  images: {
    // Pictures are served as they are, not through Vercel's image optimisation:
    // on the free Vercel plan that service has a monthly limit, and once it's
    // used up new pictures stop showing. Site pictures are already web-sized,
    // and product photos are shrunk in the browser when they're uploaded
    // (src/components/admin/image-uploader.tsx).
    unoptimized: true,
    remotePatterns: [
      {
        protocol: "https",
        hostname: "*.supabase.co",
        pathname: "/storage/v1/object/public/**",
      },
    ],
  },
};

module.exports = nextConfig;
