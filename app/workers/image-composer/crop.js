// Cloudflare's gravity {x, y} is proportional (like CSS object-position): y = 0.3 keeps 30 % of the
// cut-off height above the crop, so a face near the top can still be cut. We want the focus point as
// close to the middle of the crop as the photo allows; this gives the gravity that does it.

const along = (source, shown, focus) => {
  const hidden = 1 - Math.min(1, shown / source);
  if (hidden < 1e-6) return 0.5;
  const start = Math.min(hidden, Math.max(0, focus - (1 - hidden) / 2));
  return start / hidden;
};

export function coverGravity(photo, box, { focus_x, focus_y }) {
  const scale = Math.max(box.width / photo.width, box.height / photo.height);
  return {
    x: along(photo.width, box.width / scale, focus_x),
    y: along(photo.height, box.height / scale, focus_y),
  };
}
