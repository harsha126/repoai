export interface ApiResponse<T> {
    message: string;
    data: T;
}

export interface JobDTO {
    jobId: string;
    status: string;
    progress: number;
    error?: string;
    repoId: string;
    repoUrl: string;
    owner: string;
}
