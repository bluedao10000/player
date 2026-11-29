export function readStory(blueprint) {
  const states = new Map(
    blueprint.timeStates.map((state) => [state.id, state]),
  );
  const snapshots = new Map();
  for (const state of states.values()) {
    const eventIds = new Set();
    for (
      let ancestor = state;
      ancestor;
      ancestor = states.get(ancestor.afterStateId)
    ) {
      for (const id of ancestor.eventIds) eventIds.add(id);
    }
    const visible = {
      location: blueprint.locations.filter(
        (place) => place.firstEpisode <= state.episode,
      ),
      character: blueprint.characters.filter(
        (character) => character.firstEpisode <= state.episode,
      ),
      event: blueprint.events.filter((event) => eventIds.has(event.id)),
    };
    snapshots.set(state.id, { state, eventIds, visible });
  }
  return (id) => snapshots.get(id) || snapshots.get(blueprint.initialStateId);
}
