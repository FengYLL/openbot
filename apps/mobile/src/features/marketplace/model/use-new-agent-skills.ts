import { useQuery } from "@tanstack/react-query";
import { useQueryScope } from "@/features/auth/context/mobile-session-context";
import {
  useMobileWorkspaceActions,
  useMobileWorkspaceSelector,
} from "@/features/workspace/context/mobile-workspace-context";
import { queryKeys } from "@/features/workspace/model/query-keys";

export function useNewAgentSkills(serverId: string) {
  const available = useMobileWorkspaceSelector((workspace) => workspace.canChooseNewAgentSkills(serverId));
  const { loadNewAgentSkills } = useMobileWorkspaceActions();
  const query = useQuery({
    queryKey: queryKeys.newAgentSkills(useQueryScope(), serverId),
    enabled: available,
    staleTime: 60_000,
    retry: false,
    queryFn: () => loadNewAgentSkills(serverId),
  });
  return { available, skillIds: query.data?.skillIds };
}
