import type { StudentStatus } from './shared';

export interface Enrolment {
  id: string;
  course: { id: string; name: string };
  batch: { id: string; name: string } | null;
  status: StudentStatus;
  startedOn: string;
  endedOn: string | null;
  endReason: string;
  hasPlan: boolean;
  endsOn: string | null;
}
export interface StudentDetail {
  student: {
    id: string;
    number: number;
    name: string;
    status: StudentStatus;
    joinedOn: string;
    guardianName: string;
    guardianRelation: string;
    contact: { id: string; name: string; phone: string } | null;
    phone: string | null;
    birthDate: string | null;
    address: string;
    branchId: string | null;
    gender: 'male' | 'female' | 'other' | null;
    email: string;
    rollNo: string;
    emergencyName: string;
    emergencyPhone: string | null;
    photoId: string | null;
    archived: boolean;
    referredBy: { id: string; name: string } | null;
  };
  enrolments: Enrolment[];
  attendance: { pct: number | null; recent: { day: string; status: 'present' | 'absent' | 'late' | 'half_day' | 'leave' }[] };
  tests: { id: string; exam?: boolean; name: string; day: string; maxMarks: number; marks: number | null }[];
  files: { id: string; /** Families can download it in the portal. */ shared?: boolean; label: string; name: string; size: number; createdAt: string }[];
  referred: { students: { id: string; name: string }[]; openEnquiries: number } | null;
  discipline: { at: string; text: string; by: string | null }[];
  timeline: { at: string; kind: string; text: string; by: string | null }[] | null;
}
