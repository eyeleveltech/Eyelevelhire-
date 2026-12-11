// Jobs on the company website's careers page. The website (modern-eyelevel) keeps its jobs in src/data/careers.ts as
// `openPositions` and `jobListings`; GET /v1/public/jobs returns exactly that shape, so the website only swaps where
// the list comes from.
import { zonedParts } from './time.ts';

/** The website's titleToSlug, so the job pages keep the addresses they already have. */
export function jobSlug(title: string): string {
  return title
    .toLowerCase()
    .replace(/\s+/g, '-')
    .replace(/[^a-z0-9-]/g, '')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** One card in the list of openings (the website's OpenPosition). */
export interface WebsiteOpening {
  title: string;
  department: string;
  type: string;
  location: string;
  description: string;
  slug: string;
}

/** One job page (the website's JobListing). */
export interface WebsiteJob {
  title: string;
  department: string;
  type: string;
  location: string;
  datePosted: string; // dd/mm/yyyy, as the website writes it
  experience?: string;
  shortDescription: string;
  aboutCompany: string;
  responsibilities: string[];
  requirements: string[];
  qualities: string[];
  whatYouGet?: string[];
  benefits: string[];
}

export interface WebsiteJobs {
  openPositions: WebsiteOpening[];
  jobListings: Record<string, WebsiteJob>;
}

export interface JobForWebsite {
  title: string;
  slug: string;
  department: string;
  employmentType: string;
  location: string;
  experience: string;
  summary: string;
  responsibilities: string[];
  requirements: string[];
  qualities: string[];
  whatYouGet: string[];
  benefits: string[];
  publishedAt: Date | null;
  createdAt: Date;
}

const ddmmyyyy = (d: Date, tz: string) => {
  const p = zonedParts(d, tz);
  return `${String(p.day).padStart(2, '0')}/${String(p.month).padStart(2, '0')}/${p.year}`;
};

export function websiteJobs(jobs: JobForWebsite[], company: { aboutForJobs: string; timezone: string }): WebsiteJobs {
  const openPositions: WebsiteOpening[] = [];
  const jobListings: Record<string, WebsiteJob> = {};
  for (const j of jobs) {
    openPositions.push({ title: j.title, department: j.department, type: j.employmentType, location: j.location, description: j.summary, slug: j.slug });
    jobListings[j.slug] = {
      title: j.title,
      department: j.department,
      type: j.employmentType,
      location: j.location,
      datePosted: ddmmyyyy(j.publishedAt ?? j.createdAt, company.timezone),
      ...(j.experience ? { experience: j.experience } : {}),
      shortDescription: j.summary,
      aboutCompany: company.aboutForJobs,
      responsibilities: j.responsibilities,
      requirements: j.requirements,
      qualities: j.qualities,
      ...(j.whatYouGet.length ? { whatYouGet: j.whatYouGet } : {}),
      benefits: j.benefits,
    };
  }
  return { openPositions, jobListings };
}
