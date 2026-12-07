/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  output: "export", // static site: deploy anywhere (Vercel, Netlify, GitHub Pages)
  images: { unoptimized: true },
};
export default nextConfig;
