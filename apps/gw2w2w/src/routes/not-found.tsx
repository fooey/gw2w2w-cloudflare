import { data, href } from 'react-router';

import { SiteLayout } from '#ui/layout/SiteLayout';
import { Link } from '#ui/Link';

export function meta() {
  return [{ title: 'Not Found - gw2w2w.com' }, { name: 'robots', content: 'noindex, nofollow' }];
}

/**
 * Returning HTTP 404 via `data()` instead of letting React Router throw `getInternalRouterError`
 * renders the friendly Not Found page without logging an error stack trace for every unmatched URL.
 */
export function loader() {
  return data(null, { status: 404 });
}

export function action() {
  return data(null, { status: 404 });
}

export default function NotFoundPage() {
  return (
    <SiteLayout pageHeader="Not Found">
      <div>
        <h2>Not Found</h2>
        <p>Could not find requested resource</p>
        <br />
        <Link href={href('/')}>Return Home</Link>
      </div>
    </SiteLayout>
  );
}
