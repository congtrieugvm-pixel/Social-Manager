import type { Metadata } from "next";
import { UploadBox } from "./upload-box";

// "Tải ảnh lên" by link: Claude (MCP create_image_upload_link) or the website hands out a link
// valid 2 hours; whoever holds it drops images here without signing in. Claude then sees them
// with list_uploaded_images and posts them with publish_to_pages.
export const metadata: Metadata = { title: "Tải ảnh lên · Social Manager", robots: { index: false, follow: false } };

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const token = typeof sp.t === "string" ? sp.t : "";
  return <UploadBox token={token} />;
}
