export type SpeakerRole = string;

export interface TranscriptSegment {
  id: string;
  topic: string;
  speaker: SpeakerRole;
  text: string;
  quote?: string;
}

export type ImprovementCategory = 'app' | 'presentation' | 'landing';

export interface ImprovementItem {
  id: string;
  category: ImprovementCategory;
  audioSource: string;
  title: string;
  situation: string;
  action: string;
  impact: string;
}

export interface PlaybookPoint {
  label: string;
  detail: string;
}

export interface PlaybookBlock {
  id: string;
  title: string;
  subtitle: string;
  points: PlaybookPoint[];
}
