Feature: Review send

  @UC-REVIEW-21
  Scenario: I retry a partial send
    When I retry a partial send
    Then posted comments are never duplicated

  @UC-REVIEW-22
  Scenario: I prepare a GitLab review
    When I prepare a GitLab review
    Then threads target the appropriate commits
