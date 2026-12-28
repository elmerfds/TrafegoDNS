/**
 * Users API
 */
import { apiClient } from './client';

export type UserRole = 'admin' | 'user' | 'readonly';

export interface UserListItem {
  id: string;
  username: string;
  email: string;
  role: UserRole;
  createdAt: string;
  lastLoginAt: string | null;
}

export interface UsersResponse {
  users: UserListItem[];
  pagination: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}

export interface CreateUserInput {
  username: string;
  email: string;
  password: string;
  role: UserRole;
}

export interface UpdateUserInput {
  email?: string;
  password?: string;
  role?: UserRole;
}

export const usersApi = {
  async listUsers(page: number = 1, limit: number = 50): Promise<UsersResponse> {
    // apiClient.get already extracts response.data.data
    return apiClient.get<UsersResponse>(`/users?page=${page}&limit=${limit}`);
  },

  /** Every user, following the server's 100-per-page limit. */
  async listAllUsers(): Promise<UserListItem[]> {
    const first = await apiClient.get<UsersResponse>('/users?page=1&limit=100');
    const all = [...first.users];
    for (let page = 2; page <= first.pagination.totalPages; page++) {
      const next = await apiClient.get<UsersResponse>(`/users?page=${page}&limit=100`);
      all.push(...next.users);
    }
    return all;
  },

  async getUser(id: string): Promise<UserListItem> {
    return apiClient.get<UserListItem>(`/users/${id}`);
  },

  async createUser(data: CreateUserInput): Promise<UserListItem> {
    return apiClient.post<UserListItem>('/users', data);
  },

  async updateUser(id: string, data: UpdateUserInput): Promise<UserListItem> {
    return apiClient.put<UserListItem>(`/users/${id}`, data);
  },

  async deleteUser(id: string): Promise<void> {
    await apiClient.delete(`/users/${id}`);
  },

  // Update current user's own profile
  async updateProfile(data: { email?: string; password?: string }): Promise<UserListItem> {
    return apiClient.put<UserListItem>('/auth/profile', data);
  },
};
