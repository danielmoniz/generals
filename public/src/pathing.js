Pathing = {

  totalCost: function(path) {
    var total_cost = 0;
    for (var i = 0; i < path.length; i++) {
      var cost = path[i].getCost();
      total_cost += cost;
    }
    return total_cost;
  },

  getPartialPath: function(path,max_cost,stop_points) {
    return (typeof require !== 'undefined' ? require('./route_planner') : RoutePlanner)
      .partialPath(path,max_cost,stop_points);
  },

  makeMovementPath: function(x, y, remaining, highlight) {
    // green, yellow, orange, purple
    var turn_sprites = [
      'spr_green',
      'spr_yellow',
      'spr_orange',
      'spr_purple',
    ];
    remaining_color = (remaining - 1) % turn_sprites.length;
    if (highlight) {
      var movement_path = Crafty.e('HighlightedMovementPath');
    } else {
      var movement_path = Crafty.e('MovementPath');
    }
    movement_path.at(x, y)
    movement_path.addComponent(turn_sprites[remaining_color])

    return movement_path;
  },

  destroyMovementPath: function(movement_path) {
    if (movement_path === undefined) return;
    for (var i=0; i<movement_path.length; i++) {
      movement_path[i][0].destroy();
      movement_path[i][1].destroy();
    }
  },

  getPathList: function(move_target_path) {
    var path_list = [];
    for (var i in move_target_path) {
      var node = move_target_path[i];
      path_list.push({ x: node.x, y: node.y });
    }
    return path_list;
  },

  getPathFromPathList: function(graph, path_list) {
    if (path_list === undefined || path_list.length == 0) return undefined;

    var move_path = [];
    for (var i in path_list) {
      move_path.push(graph.grid[path_list[i].x][path_list[i].y]);
    }
    return move_path;
  },

}

function highlightPath(movement_path) {
  for (var i=0; i<movement_path.length; i++) {
    movement_path[i][1].visible = true;
  }
}

// May not need this if using triggers
function unhighlightPath(movement_path) {
  for (var i=0; i<movement_path.length; i++) {
    movement_path[i][1].visible = false;
  }
}

if (typeof module !== 'undefined' && typeof module.exports !== 'undefined') {
  module.exports = Pathing;
} else {
  this.Pathing = Pathing;
}

