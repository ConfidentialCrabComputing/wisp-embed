<?php

namespace Wisp\Embed;

use WP_Comment;
use WP_Error;
use WP_Post;

/*
 * The actions on pages, articles and comments. WordPress declares only
 * reads for them, so this extension adds the changes to the same registry.
 * The text of a page is changed by replacing words in it, never as a whole:
 * its layout is in the same text.
 */
final class Content
{
    private const CATEGORY = 'wisp-embed-content';
    private const STATES = ['publish', 'draft', 'pending', 'private'];
    /** Other extensions keep private notes in the same table, such as the notes of an order. */
    private const PUBLIC_COMMENTS = ['', 'comment', 'review'];
    private const COMMENT_STATES = ['approve', 'hold', 'spam', 'trash'];

    public static function register(): void
    {
        add_action('wp_abilities_api_categories_init', fn () => wp_register_ability_category(self::CATEGORY, ['label' => 'Pages and comments', 'description' => 'The pages, the articles and the comments of the site.']));
        add_action('wp_abilities_api_init', [self::class, 'actions']);
    }

    private static function add(string $name, string $label, string $description, array $properties, array $required, bool $isRead, callable $may, callable $run, array $more = []): void
    {
        wp_register_ability("wisp-embed/$name", [
            'label' => $label,
            'description' => $description,
            'category' => self::CATEGORY,
            'input_schema' => ['type' => 'object', 'properties' => $properties, 'required' => $required, 'additionalProperties' => false, 'default' => []],
            'output_schema' => ['type' => 'object'],
            'permission_callback' => $may,
            'execute_callback' => function (mixed $input = null) use ($run): mixed {
                try {
                    return $run((array) $input);
                } catch (Refusal $refusal) {
                    return new WP_Error('refused', $refusal->getMessage());
                }
            },
            'meta' => ['annotations' => ['readonly' => $isRead, 'destructive' => false, 'idempotent' => $isRead], 'show_in_rest' => false, ...$more],
        ]);
    }

    public static function actions(): void
    {
        $id = ['type' => 'integer', 'minimum' => 1];
        $mayEdit = fn (mixed $input) => current_user_can('edit_post', (int) ($input['id'] ?? 0));
        $mayModerate = fn (mixed $input) => current_user_can('moderate_comments') && (!isset($input['id']) || current_user_can('edit_comment', (int) $input['id']));
        $state = ['type' => 'string', 'enum' => self::STATES, 'description' => 'publish puts it on the site, draft takes it off'];
        $commentState = ['type' => 'string', 'enum' => self::COMMENT_STATES];
        self::add('pages-query', 'Find pages and articles', 'Finds pages and articles by words, type and state: title, state, address and last change.', ['search' => ['type' => 'string'], 'type' => ['type' => 'string', 'enum' => self::types()], 'status' => $state], [], true, fn () => current_user_can('edit_posts'), [self::class, 'find']);
        self::add('page-get', 'Read a page', 'Reads one page or article: title, state, text and address.', ['id' => $id], ['id'], true, $mayEdit, fn (array $input) => self::facts(self::post($input), true));
        self::add('page-update', 'Change a page', 'Changes the title or the state of a page or an article.', ['id' => $id, 'title' => ['type' => 'string', 'maxLength' => 200], 'status' => $state], ['id'], false, $mayEdit, [self::class, 'update']);
        self::add('page-replace-text', 'Change words on a page', 'Replaces words in the text of a page or an article. Give the words exactly as page-get writes them, enough of them to be found once. The layout stays.', ['id' => $id, 'words' => ['type' => 'string', 'minLength' => 2], 'new_words' => ['type' => 'string']], ['id', 'words', 'new_words'], false, $mayEdit, [self::class, 'replace'], ['wispUndo' => fn (array $input) => ['wisp-embed/page-replace-text', ['id' => $input['id'], 'words' => $input['new_words'], 'new_words' => $input['words']]]]);
        self::add('page-create', 'Create a page', 'Creates a page or an article as a draft, which the site does not show. Paragraphs are separated by an empty line.', ['title' => ['type' => 'string', 'maxLength' => 200], 'text' => ['type' => 'string'], 'type' => ['type' => 'string', 'enum' => ['page', 'post'], 'description' => 'post is an article of the blog']], ['title', 'text'], false, fn () => current_user_can('edit_posts') && current_user_can('edit_pages'), [self::class, 'create'], ['wispUndo' => fn (array $input, array $made) => ['wisp-embed/page-discard', ['id' => $made['id']]]]);
        self::add('page-discard', 'Throw away a draft', 'Puts a draft in the trash of WordPress, where it stays 30 days.', ['id' => $id], ['id'], false, fn (mixed $input) => current_user_can('delete_post', (int) ($input['id'] ?? 0)), [self::class, 'discard']);
        self::add('comments-query', 'Find comments', 'Finds comments by words and state, without who wrote them.', ['search' => ['type' => 'string'], 'status' => $commentState], [], true, $mayModerate, [self::class, 'comments']);
        self::add('comment-get', 'Read a comment', 'Reads one comment.', ['id' => $id], ['id'], true, $mayModerate, fn (array $input) => self::comment($input));
        self::add('comment-update-status', 'Moderate a comment', 'Publishes a comment, puts it back in the queue, or files it as spam or trash.', ['id' => $id, 'status' => $commentState], ['id', 'status'], false, $mayModerate, [self::class, 'moderate']);
        self::add('comment-reply', 'Answer a comment', 'Publishes an answer under a comment, in the name of the person who approves it.', ['id' => $id, 'text' => ['type' => 'string', 'maxLength' => 2000]], ['id', 'text'], false, $mayModerate, [self::class, 'reply'], ['wispUndo' => fn (array $input, array $made) => ['wisp-embed/comment-update-status', ['id' => $made['id'], 'status' => 'trash']]]);
    }

    /** @return string[] The kinds of pages that the site shows, without products and files. */
    private static function types(): array
    {
        return array_values(array_diff(get_post_types(['public' => true]), ['product', 'attachment']));
    }

    private static function post(array $input): WP_Post
    {
        $post = get_post((int) $input['id']);
        if (!$post || !in_array($post->post_type, self::types(), true) || $post->post_status === 'trash') {
            throw new Refusal('This page does not exist. Find it with pages-query.');
        }
        return $post;
    }

    private static function facts(WP_Post $post, bool $isWhole = false): array
    {
        $facts = ['id' => $post->ID, 'title' => wp_specialchars_decode($post->post_title, ENT_QUOTES), 'type' => $post->post_type, 'status' => $post->post_status, 'changed' => $post->post_modified, 'address' => get_permalink($post)];
        if ($isWhole) {
            $facts['text'] = Shop::plain(do_blocks($post->post_content));
        }
        return $facts;
    }

    public static function find(mixed $input): array
    {
        $statuses = self::STATES;
        if (isset($input['status'])) {
            $statuses = [$input['status']];
        }
        $found = get_posts(['s' => $input['search'] ?? '', 'post_type' => (array) ($input['type'] ?? self::types()), 'post_status' => $statuses, 'numberposts' => 40, 'orderby' => 'modified']);
        $mine = array_values(array_filter($found, fn (WP_Post $post) => current_user_can('edit_post', $post->ID)));
        return ['pages' => array_map(fn (WP_Post $post) => self::facts($post), $mine)];
    }

    private static function save(int $postID, array $changes): void
    {
        $saved = wp_update_post(wp_slash(['ID' => $postID, ...$changes]), true);
        if (is_wp_error($saved)) {
            throw new Refusal($saved->get_error_message());
        }
    }

    public static function update(array $input): array
    {
        $post = self::post($input);
        if (($input['status'] ?? '') === 'publish' && !current_user_can(get_post_type_object($post->post_type)->cap->publish_posts)) {
            throw new Refusal('notAllowed');
        }
        self::save($post->ID, array_filter(['post_title' => $input['title'] ?? null, 'post_status' => $input['status'] ?? null], fn (?string $value) => $value !== null));
        return self::facts(get_post($post->ID));
    }

    public static function replace(array $input): array
    {
        $post = self::post($input);
        $words = $input['words'];
        if (!str_contains($post->post_content, $words)) {
            $words = esc_html($words);
        }
        $times = substr_count($post->post_content, $words);
        if ($times !== 1) {
            throw new Refusal("These words are $times times in the text of this page. Give words that are there once, as the page writes them, without a link or bold in the middle. A page made with a page builder is changed there.");
        }
        self::save($post->ID, ['post_content' => str_replace($words, esc_html($input['new_words']), $post->post_content)]);
        return self::facts(get_post($post->ID));
    }

    public static function create(array $input): array
    {
        $blocks = array_map(fn (string $part) => "<!-- wp:paragraph -->\n<p>" . nl2br(esc_html(trim($part))) . "</p>\n<!-- /wp:paragraph -->", array_filter((array) preg_split('/\n\s*\n/', $input['text'])));
        $made = wp_insert_post(wp_slash(['post_type' => $input['type'] ?? 'page', 'post_status' => 'draft', 'post_title' => $input['title'], 'post_content' => implode("\n\n", $blocks)]), true);
        if (is_wp_error($made)) {
            throw new Refusal($made->get_error_message());
        }
        return self::facts(get_post($made));
    }

    public static function discard(array $input): array
    {
        $post = self::post($input);
        if ($post->post_status !== 'draft') {
            throw new Refusal('Only a draft can be thrown away here.');
        }
        wp_trash_post($post->ID);
        return ['id' => $post->ID, 'status' => 'trash'];
    }

    private static function comment(array $input): array
    {
        $comment = get_comment((int) $input['id']);
        if (!$comment || !in_array($comment->comment_type, self::PUBLIC_COMMENTS, true)) {
            throw new Refusal('This comment does not exist. Find it with comments-query.');
        }
        return self::said($comment);
    }

    private static function said(WP_Comment $comment): array
    {
        $states = ['1' => 'approve', '0' => 'hold'];
        return ['id' => (int) $comment->comment_ID, 'author' => $comment->comment_author, 'text' => Fields::plain($comment->comment_content), 'status' => $states[$comment->comment_approved] ?? $comment->comment_approved, 'date' => $comment->comment_date, 'page' => get_the_title((int) $comment->comment_post_ID)];
    }

    public static function comments(mixed $input): array
    {
        $found = get_comments(['search' => $input['search'] ?? '', 'status' => $input['status'] ?? 'all', 'number' => 40, 'type__in' => ['comment', 'review']]);
        return ['comments' => array_map([self::class, 'said'], $found)];
    }

    public static function moderate(array $input): array
    {
        self::comment($input);
        wp_set_comment_status((int) $input['id'], $input['status']);
        return self::comment($input);
    }

    public static function reply(array $input): array
    {
        self::comment($input);
        $under = get_comment((int) $input['id']);
        $person = wp_get_current_user();
        $made = wp_insert_comment(wp_slash(['comment_post_ID' => $under->comment_post_ID, 'comment_parent' => $under->comment_ID, 'comment_content' => $input['text'], 'user_id' => $person->ID, 'comment_author' => $person->display_name, 'comment_author_email' => $person->user_email, 'comment_approved' => 1]));
        if (!$made) {
            throw new Refusal('WordPress did not keep this answer.');
        }
        return self::comment(['id' => $made]);
    }
}
