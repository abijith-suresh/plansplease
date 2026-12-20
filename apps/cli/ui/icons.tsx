import type { JSX } from "@solidjs/web";

function Icon(props: { children: JSX.Element; size?: number }) {
  return (
    <svg
      width={props.size ?? 16}
      height={props.size ?? 16}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      stroke-width="1.5"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      {props.children}
    </svg>
  );
}

export const CopyIcon = () => (
  <Icon>
    <rect x="5.5" y="5.5" width="8" height="8" rx="1.5" />
    <path d="M3.5 10.5H3A1.5 1.5 0 0 1 1.5 9V3A1.5 1.5 0 0 1 3 1.5h6A1.5 1.5 0 0 1 10.5 3v.5" />
  </Icon>
);
export const CheckIcon = () => (
  <Icon>
    <path d="M3.5 8.5l3 3 6-7" />
  </Icon>
);
export const TrashIcon = () => (
  <Icon>
    <path d="M2.5 4.5h11M6.5 2.5h3M4 4.5l.6 8.1a1 1 0 0 0 1 .9h4.8a1 1 0 0 0 1-.9l.6-8.1" />
  </Icon>
);
export const RefreshIcon = () => (
  <Icon>
    <path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9M13.5 2.5v3h-3" />
  </Icon>
);
export const StackIcon = () => (
  <Icon>
    <path d="M8 1.75l6 3.25-6 3.25L2 5l6-3.25z" />
    <path d="M2 8l6 3.25L14 8M2 11l6 3.25L14 11" />
  </Icon>
);
export const GearIcon = () => (
  <Icon>
    <path d="M6.9 1.75h2.2l.35 1.8 1.25.72 1.73-.6 1.1 1.9-1.38 1.2v1.46l1.38 1.2-1.1 1.9-1.73-.6-1.25.72-.35 1.8H6.9l-.35-1.8-1.25-.72-1.73.6-1.1-1.9 1.38-1.2V6.77l-1.38-1.2 1.1-1.9 1.73.6 1.25-.72.35-1.8z" />
    <circle cx="8" cy="8" r="2" />
  </Icon>
);
export const SignOutIcon = () => (
  <Icon>
    <path d="M6 2.5H3.5a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1H6M10.5 11l3-3-3-3M13.5 8h-7" />
  </Icon>
);
export const PowerIcon = () => (
  <Icon>
    <path d="M8 1.75v5.5M4.6 3.9a5.25 5.25 0 1 0 6.8 0" />
  </Icon>
);
export const MenuIcon = () => (
  <Icon size={18}>
    <path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" />
  </Icon>
);
export const CloseIcon = (props: { size?: number }) => (
  <Icon size={props.size ?? 18}>
    <path d="M4 4l8 8M12 4l-8 8" />
  </Icon>
);
export const SortIcon = () => (
  <svg
    class="sort-icon"
    width="12"
    height="12"
    viewBox="0 0 12 12"
    fill="none"
    stroke="currentColor"
    stroke-width="1.5"
    stroke-linecap="round"
    stroke-linejoin="round"
    aria-hidden="true"
  >
    <path d="M3 7.5L6 4.5l3 3" />
  </svg>
);

/** The plansplease "P" glyph, drawn in theme tokens instead of the fixed brand colors. */
export const BrandMark = () => (
  <svg class="brand-mark" viewBox="0 0 64 64" aria-hidden="true">
    <rect width="64" height="64" rx="14" />
    <path d="M14.904 54V10H33.513Q41.304 10 45.2 13.239Q49.096 16.478 49.096 22.772Q49.096 28.975 45.047 32.26Q40.999 35.544 32.779 35.544H22.818V54ZM22.818 29.311H33.146Q37.057 29.311 39.104 27.585Q41.151 25.858 41.151 22.833Q41.151 20.053 39.257 18.143Q37.363 16.233 33.054 16.233H22.818Z" />
  </svg>
);
