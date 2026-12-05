// Ключи кэша запросов, общие для нескольких страниц.
export const familyMembersQueryKey = ['family', 'members'] as const;
export const invitationsQueryKey = ['invitations'] as const;
// Пул желаний и одно желание (F2, R-15).
export const wishesQueryKey = ['wishes'] as const;
export const wishQueryKey = (wishId: string) => ['wishes', wishId] as const;
